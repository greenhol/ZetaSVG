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
    animationSpeed: number;
}

// Geometry
const IM_RANGE_FACTOR = 2;          // the imaginary range is this many times the configured range (range 5 -> Re 5, Im 10)
const IM_DOTS_PER_STEP = 2;         // dots per grid step along Im (the distance between two neighbouring dots is imStep / this)
const HALF_EXTENT = 4;              // half width of the footprint along x (Im, the longer side) in world units; z (Re) gets HALF_EXTENT / IM_RANGE_FACTOR
const AXIS_SEGMENT_LENGTH = 1;      // axes are split into paths of this length (world units), so nearby parts are not hidden
const Y_AXIS_HEIGHT = 5;            // length of the y axis in world units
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

interface MovingAxes {
    reAxis: [Vector3, Vector3];     // along z, at Im = 0
    yAxis: [Vector3, Vector3];      // along y, at 0+0i
    reAxisVisible: boolean;
    yAxisVisible: boolean;
}

@InitializeAfterConstruct()
export class RiemannZeta extends World {

    // Dots live in a pool of (gridDensity rows) x (gridDensity * IM_DOTS_PER_STEP slots).
    // While animating, a slot that leaves the near edge is reused for the next dot at the far edge.
    private _dots: Circle3d[][] = [];       // [row][slot]
    private _heights: number[][] = [];      // [row][slot] cached |zeta| in world units
    private _slotIndex: number[] = [];      // Im lattice index each slot currently shows (NaN = nothing calculated yet)
    private _reAxis: Path3d[] = [];
    private _yAxis: Path3d[] = [];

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
            animationSpeed: 0,
        },
        "riemannZetaConfig",
        [
            CREATE.createFloatField('reCenter', 'Re(Center)', 'Center point (Real)', -10, 10),
            CREATE.createFloatField('imCenter', 'Im(Center)', 'Center point (Imaginary)', -1000, 1000),
            CREATE.createFloatField('range', 'Range', 'Range to draw for Real and Imaginary space', 0.1, 50),
            CREATE.createIntegerField('gridDensity', 'Grid density', 'Density of grid (expensive)', 3, 50),
            CREATE.createIntegerField('precision', 'Precision', 'Number of series terms (raise for large Im)', 1, 300),
            CREATE.createFloatField('animationSpeed', 'Animation speed', 'Dots per tick along Im (0 = off, 0.05 = 1.25 dots/s at 25 ticks/s)', 0, 1),
        ],
    );

    override backgroundColour: string = BACKGROUND_COLOUR;

    /**
     * Slides the plotted window along Im by animationSpeed dots per tick
     * (one dot = distance between two neighbouring dots along Im; at 25 ticks per second, 0.05 = 1.25 dots per second).
     * The shift depends on t only. Calculated values are cached per Im lattice index.
     */
    public transitionToStateAt(t: number): void {
        const { animationSpeed } = this.config.data;
        if (animationSpeed <= 0) return;
        this.update(t * animationSpeed);
    }

    private build(): void {
        this.buildDots();
        this.buildAxes();
        this.update(0);
    }

    /** World units per complex unit. One factor for x, y and z, so the plot is not distorted. Fits the Im range into the footprint. */
    private get worldScale(): number {
        return (2 * HALF_EXTENT) / (this.config.data.range * IM_RANGE_FACTOR);
    }

    /** Distance between two neighbouring grid rows in Re. */
    private get reStep(): number {
        return this.config.data.range / Math.max(this.config.data.gridDensity - 1, 1);
    }

    /** Distance between two neighbouring dots in Im (the unit of animationSpeed). */
    private get dotStep(): number {
        const imRange = this.config.data.range * IM_RANGE_FACTOR;
        return imRange / Math.max(this.config.data.gridDensity - 1, 1) / IM_DOTS_PER_STEP;
    }

    private get slotCount(): number {
        return this.config.data.gridDensity * IM_DOTS_PER_STEP;
    }

    /** Creates the dot pool once. Positions and visibility are set in update(). */
    private buildDots(): void {
        const { gridDensity } = this.config.data;
        const slots = this.slotCount;

        for (let i = 0; i < gridDensity; i++) {
            const row: Circle3d[] = [];
            for (let s = 0; s < slots; s++) {
                const dot = new Circle3d(Vector3.origin(), DOT_RADIUS, this.dotStyle, false);
                row.push(dot);
                this.circles.push(dot);
            }
            this._dots.push(row);
            this._heights.push(new Array<number>(slots).fill(0));
        }
        this._slotIndex = new Array<number>(slots).fill(NaN);
    }

    /**
     * Places the dots for a window that is shifted by offsetDots dots along Im.
     * Dot position: x = Im, z = -Re (positive Re towards the camera), y = |zeta|, all relative to the window center.
     * Lattice index k stands for Im = imCenter - imRange / 2 + k * dotStep, the window shows the indices offsetDots ... offsetDots + slots - 1.
     */
    private update(offsetDots: number): void {
        const { reCenter, range, gridDensity } = this.config.data;
        const scale = this.worldScale;
        const slots = this.slotCount;
        const imRange = range * IM_RANGE_FACTOR;
        const dotStep = this.dotStep;
        const firstIndex = Math.floor(offsetDots);

        for (let s = 0; s < slots; s++) {
            // Each slot shows the one lattice index in firstIndex ... firstIndex + slots - 1 that is congruent to it
            const index = firstIndex + this.mod(s - firstIndex, slots);
            const relative = index - offsetDots;    // position in dots from the near edge of the window
            const visible = relative >= 0 && relative <= slots - 1;

            if (visible && this._slotIndex[s] !== index) {
                this.calculateSlot(s, index);
            }

            const x = IM_DIRECTION * (relative * dotStep - imRange / 2) * scale;
            for (let i = 0; i < gridDensity; i++) {
                const dot = this._dots[i][s];
                dot.visible = visible;
                if (visible) {
                    dot.position = {
                        x,
                        y: this._heights[i][s],
                        z: RE_DIRECTION * (this.reAt(i) - reCenter) * scale,
                    };
                }
            }
        }

        this.updateMovingAxes(offsetDots * dotStep);
    }

    /** Calculates |zeta| for all rows of one slot at the given Im lattice index. */
    private calculateSlot(slot: number, index: number): void {
        const { imCenter, range, gridDensity, precision } = this.config.data;
        const im = imCenter - (range * IM_RANGE_FACTOR) / 2 + index * this.dotStep;

        for (let i = 0; i < gridDensity; i++) {
            const value = zetaAbs({ re: this.reAt(i), im }, precision);
            this._heights[i][slot] = this.clampHeight(value * this.worldScale);
        }
        this._slotIndex[slot] = index;
    }

    /** Re value of a grid row. */
    private reAt(row: number): number {
        return this.config.data.reCenter - this.config.data.range / 2 + row * this.reStep;
    }

    /**
     * Axes through 0+0i. An axis is only drawn if its position lies inside the grid:
     * - Im axis (along x) needs Re = 0 inside the grid
     * - Re axis (along z) needs Im = 0 inside the grid (it moves while animating)
     * - y axis needs both (it moves while animating)
     */
    private buildAxes(): void {
        const { reCenter } = this.config.data;
        const scale = this.worldScale;

        const imHalfExtent = HALF_EXTENT;                       // footprint half length along x
        const reHalfExtent = HALF_EXTENT / IM_RANGE_FACTOR;     // footprint half length along z
        const originZ = -RE_DIRECTION * reCenter * scale;

        if (Math.abs(originZ) <= reHalfExtent) {
            this.addAxis({ x: -imHalfExtent, y: 0, z: originZ }, { x: imHalfExtent, y: 0, z: originZ });
        }

        // Moving axes: always created, shown or hidden in update()
        const moving = this.movingAxes(0);
        this._reAxis = this.addAxis(...moving.reAxis);
        this._yAxis = this.addAxis(...moving.yAxis);

        // Reference lines parallel to the Im axis at fixed Re values
        for (const re of REFERENCE_LINES_RE) {
            const z = RE_DIRECTION * (re - reCenter) * scale;
            if (Math.abs(z) <= reHalfExtent) {
                this.addAxis({ x: -imHalfExtent, y: 0, z }, { x: imHalfExtent, y: 0, z }, this.referenceLineStyle);
            }
        }
    }

    /** End points and visibility of the axes that follow 0+0i, for a window shifted by imShift (in Im units). */
    private movingAxes(imShift: number): MovingAxes {
        const { reCenter, imCenter } = this.config.data;
        const scale = this.worldScale;
        const reHalfExtent = HALF_EXTENT / IM_RANGE_FACTOR;

        // World position of 0+0i
        const originX = -IM_DIRECTION * (imCenter + imShift) * scale;
        const originZ = -RE_DIRECTION * reCenter * scale;
        const reInside = Math.abs(originZ) <= reHalfExtent;
        const imInside = Math.abs(originX) <= HALF_EXTENT;

        return {
            reAxis: [{ x: originX, y: 0, z: -reHalfExtent }, { x: originX, y: 0, z: reHalfExtent }],
            yAxis: [{ x: originX, y: 0, z: originZ }, { x: originX, y: Y_AXIS_HEIGHT, z: originZ }],
            reAxisVisible: imInside,
            yAxisVisible: reInside && imInside,
        };
    }

    private updateMovingAxes(imShift: number): void {
        const moving = this.movingAxes(imShift);
        this.moveAxis(this._reAxis, moving.reAxis, moving.reAxisVisible);
        this.moveAxis(this._yAxis, moving.yAxis, moving.yAxisVisible);
    }

    /** Start and end point of every short path of a line. */
    private axisSegments(from: Vector3, to: Vector3): [Vector3, Vector3][] {
        const count = Math.max(1, Math.ceil(Vector3.distance(from, to) / AXIS_SEGMENT_LENGTH));
        return Array.from({ length: count }, (_, i): [Vector3, Vector3] => [
            Vector3.interpolate(from, to, i / count),
            Vector3.interpolate(from, to, (i + 1) / count),
        ]);
    }

    /** Adds a line from `from` to `to`, split into short paths. */
    private addAxis(from: Vector3, to: Vector3, style: PathStyle = this.axisStyle): Path3d[] {
        const segments = this.axisSegments(from, to).map(([start, end]) => new Path3d([start, end], false, true, style));
        this.paths.push(...segments);
        return segments;
    }

    /** Moves an existing line (same length as when it was added) and shows or hides it. */
    private moveAxis(axis: Path3d[], [from, to]: [Vector3, Vector3], visible: boolean): void {
        this.axisSegments(from, to).forEach(([start, end], i) => {
            axis[i].path = [start, end];
            axis[i].visible = visible;
        });
    }

    private mod(a: number, n: number): number {
        return ((a % n) + n) % n;
    }

    /** Non-finite values (pole) are drawn at the cap. */
    private clampHeight(height: number): number {
        return Number.isFinite(height) ? Math.min(height, 5000) : 5000;
    }
}