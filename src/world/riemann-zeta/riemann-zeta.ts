import { ModuleConfig } from '../../../shared/config';
import { InitializeAfterConstruct } from '../../../shared/initializable';
import { ONE_DEGREE } from '../../types/constants';
import { Circle3d, circleStyle } from '../../types/shape/circle';
import { Path3d, PathStyle, pathStyle } from '../../types/shape/path';
import { Vector3 } from '../../types/vector-3';
import { CREATE } from '../ui/world-config-field-creator';
import { World, WorldConfig } from '../world';
import { zetaAbs } from './riemann-zeta.calc';

interface RiemannZetaConfig extends WorldConfig {
    reCenter: number;
    imCenter: number;
    range: number;
    gridDensity: number;
    precision: number;
}

// Geometry
const IM_RANGE_FACTOR = 2;          // the imaginary range is this many times the configured range (range 5 -> Re 5, Im 10)
const HALF_EXTENT = 4;              // half width of the footprint along x (Im, the longer side) in world units; z (Re) gets HALF_EXTENT / IM_RANGE_FACTOR
const AXIS_SEGMENT_LENGTH = 1;      // axes are split into paths of this length (world units), so nearby parts are not hidden
const IM_DIRECTION = 1;             // +1: positive Im goes along +x, -1 mirrors it (swaps left/right and near/far at once)
const RE_DIRECTION = -1;            // -1: positive Re goes along -z, i.e. towards the camera (camera sits at negative z)
const REFERENCE_LINES_RE = [0.5, 1]; // additional lines parallel to the Im axis, one per Re value (drawn only if inside the Re range)

// Look
const DOT_RADIUS = 1.5;               // NOT in world units (see calibration notes), scale up for bigger dots
const DOT_COLOUR = '#FFA500';       // orange
const DOT_OPACITY = 0.8;
const AXIS_COLOUR = '#ddd';
const AXIS_WIDTH = 2;               // locked stroke width, does not scale with distance
const REFERENCE_LINE_COLOUR = '#777'; // darker grey than the axes
const BACKGROUND_COLOUR = '#333';

@InitializeAfterConstruct()
export class RiemannZeta extends World {

    private dotStyle = circleStyle()
        .strokeWidth(0)
        .strokeOpacity(0)
        .fill(DOT_COLOUR)
        .fillOpacity(DOT_OPACITY)
        .get();

    private axisStyle = pathStyle()
        .strokeWidth(AXIS_WIDTH)
        .stroke(AXIS_COLOUR)
        .strokeLinecap('butt')
        .get();

    private referenceLineStyle = pathStyle()
        .strokeWidth(AXIS_WIDTH)
        .stroke(REFERENCE_LINE_COLOUR)
        .strokeLinecap('butt')
        .get();

    constructor() {
        super();
        this.build();
    }

    override config = new ModuleConfig<RiemannZetaConfig>(
        {
            cameraPerspective: {
                position: { x: 0, y: 0, z: -6 },
                angleX: 45 * ONE_DEGREE,
                angleY: 45 * ONE_DEGREE,
                angleZ: 0 * ONE_DEGREE,
                fov: 90,
                type: 'Orbit',
            },
            reCenter: 0.5,
            imCenter: 0,
            range: 5,
            gridDensity: 20,
            precision: 100,
        },
        "riemannZetaConfig",
        [
            CREATE.createFloatField('reCenter', 'Re(Center)', 'Center point (Real)', -10, 10),
            CREATE.createFloatField('imCenter', 'Im(Center)', 'Center point (Imaginary)', -1000, 1000),
            CREATE.createFloatField('range', 'Range', 'Range to draw for Real and Imaginary space', 0.1, 50),
            CREATE.createIntegerField('gridDensity', 'Grid density', 'Density of grid (expensive)', 3, 50),
            CREATE.createIntegerField('precision', 'Precision', 'Number of series terms (raise for large Im)', 1, 300),
        ],
    );

    override backgroundColour: string = BACKGROUND_COLOUR;

    public transitionToStateAt(t: number): void {
        // No Animation - nothing to do here
    }

    private build(): void {
        this.buildDots();
        this.buildAxes();
    }

    /** World units per complex unit. One factor for x, y and z, so the plot is not distorted. Fits the Im range into the footprint. */
    private get worldScale(): number {
        return (2 * HALF_EXTENT) / (this.config.data.range * IM_RANGE_FACTOR);
    }

    /** One dot per grid point: x = Im, z = -Re (positive Re towards the camera), y = |zeta|, all relative to the grid center. */
    private buildDots(): void {
        const { reCenter, imCenter, range, gridDensity, precision } = this.config.data;
        const scale = this.worldScale;
        const imRange = range * IM_RANGE_FACTOR;
        const reStep = range / Math.max(gridDensity - 1, 1);
        const imStep = imRange / Math.max(gridDensity - 1, 1);

        for (let i = 0; i < gridDensity; i++) {
            const re = reCenter - range / 2 + i * reStep;
            for (let j = 0; j < gridDensity; j += 0.5) {
                const im = imCenter - imRange / 2 + j * imStep;

                const height = this.clampHeight(zetaAbs({ re, im }, precision) * scale);
                const position: Vector3 = {
                    x: IM_DIRECTION * (im - imCenter) * scale,
                    y: height,
                    z: RE_DIRECTION * (re - reCenter) * scale,
                };
                this.circles.push(new Circle3d(position, DOT_RADIUS, this.dotStyle));
            }
        }
    }

    /**
     * Axes through 0+0i. An axis is only drawn if its position lies inside the grid:
     * - Im axis (along x) needs Re = 0 inside the grid
     * - Re axis (along z) needs Im = 0 inside the grid
     * - y axis needs both
     */
    private buildAxes(): void {
        const { reCenter, imCenter } = this.config.data;
        const scale = this.worldScale;

        // World position of 0+0i
        const originX = -IM_DIRECTION * imCenter * scale;
        const originZ = -RE_DIRECTION * reCenter * scale;
        const imHalfExtent = HALF_EXTENT;                       // footprint half length along x
        const reHalfExtent = HALF_EXTENT / IM_RANGE_FACTOR;     // footprint half length along z
        const reInside = Math.abs(originZ) <= reHalfExtent;
        const imInside = Math.abs(originX) <= imHalfExtent;

        if (reInside) {
            this.addAxis({ x: -imHalfExtent, y: 0, z: originZ }, { x: imHalfExtent, y: 0, z: originZ });
        }
        if (imInside) {
            this.addAxis({ x: originX, y: 0, z: -reHalfExtent }, { x: originX, y: 0, z: reHalfExtent });
        }
        if (reInside && imInside) {
            this.addAxis({ x: originX, y: 0, z: originZ }, { x: originX, y: 5, z: originZ });
        }

        // Reference lines parallel to the Im axis at fixed Re values
        for (const re of REFERENCE_LINES_RE) {
            const z = RE_DIRECTION * (re - reCenter) * scale;
            if (Math.abs(z) <= reHalfExtent) {
                this.addAxis({ x: -imHalfExtent, y: 0, z }, { x: imHalfExtent, y: 0, z }, this.referenceLineStyle);
            }
        }
    }

    /** Adds a line from `from` to `to`, split into short paths. */
    private addAxis(from: Vector3, to: Vector3, style: PathStyle = this.axisStyle): void {
        const segments = Math.max(1, Math.ceil(Vector3.distance(from, to) / AXIS_SEGMENT_LENGTH));
        for (let i = 0; i < segments; i++) {
            const start = Vector3.interpolate(from, to, i / segments);
            const end = Vector3.interpolate(from, to, (i + 1) / segments);
            this.paths.push(new Path3d([start, end], false, true, style));
        }
    }

    /** Non-finite values (pole) are drawn at the cap. */
    private clampHeight(height: number): number {
        return Number.isFinite(height) ? Math.min(height, 5000) : 5000;
    }
}