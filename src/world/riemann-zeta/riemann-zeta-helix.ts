import { rectangleStyle, RectangleStyle } from './../../types/shape/rectangle/rectangle-style';
import { ModuleConfig } from '../../../shared/config';
import { InitializeAfterConstruct } from '../../../shared/initializable';
import { ONE_DEGREE } from '../../types/constants';
import { Circle3d, circleStyle } from '../../types/shape/circle';
import { Path3d, pathStyle } from '../../types/shape/path';
import { Rectangle3d } from '../../types/shape/rectangle';
import { Vector3 } from '../../types/vector-3';
import { CREATE } from '../ui/world-config-field-creator';
import { World, WorldConfig } from '../world';
import { findZero, HARDY_MIN_T, hardyZFromZeta, zeta } from './riemann-zeta.calc';

interface RiemannZetaHelixConfig extends WorldConfig {
    tStart: number;
    tRange: number;
    precision: number;
    sampleDensity: number;
    animationSpeed: number;
}

// One calculated sample of zeta(1/2 + it) on the sample grid
interface HelixPoint {
    index: number;      // sample grid index (NaN = not calculated yet)
    re: number;
    im: number;
    hardy: number;      // Hardy Z at this sample, NaN below HARDY_MIN_T
}

// Geometry
const Z_LENGTH = 7.5;
const SPIRAL_SCALE = 0.75;          // world units per unit of zeta, same for x and y
const X_DIRECTION = 1;              // +1: Re(zeta) along +x, -1 mirrors it
const Y_DIRECTION = 1;              // +1: Im(zeta) along +y, -1 mirrors it
const AXIS_SEGMENT_LENGTH = 1;      // the t axis is split into paths of this length (world units), so nearby parts are not hidden
const MAX_ZERO_DOTS = 40;           // size of the zero dot pool; further zeros in the window are not shown

// Look
const CURVE_COLOUR = '#338dc9';
const CURVE_WIDTH = 3;            // locked stroke width, does not scale with distance
const ZERO_COLOUR = '#ffffff';
const ZEROs_OPACITY = 0;
const ZEROS_RADIUS = 1.5;              // NOT in world units (see calibration notes), scale up for bigger dots
const AXIS_COLOUR = '#ddd';
const AXIS_WIDTH = 2;               // locked stroke width, does not scale with distance
const BACKGROUND_COLOUR = '#333';

@InitializeAfterConstruct()
export class RiemannZetaHelix extends World {

    // The curve is a pool of segmentCount short paths (segment j joins samples j and j + 1).
    // Samples sit on a fixed grid t = tStart + k / sampleDensity. A slot that leaves the old end of the buffer
    // is reused for the newest segment.
    private _segments: Path3d[] = [];
    private _segmentIndex: number[] = [];       // segment index each slot currently shows (NaN = none yet)
    private _slotZero: (number | null)[] = [];  // t of the zero inside the slot's segment, if any
    private _points: HelixPoint[] = [];         // ring buffer of calculated samples, indexed by k mod (segmentCount + 1)
    private _currentDot: Circle3d = new Circle3d(Vector3.origin(), 2, circleStyle()
        .strokeOpacity(0)
        .fill('#fff')
        .fillOpacity(0.8)
        .get()
    );
    private _zeroDots: Circle3d[] = [];

    private _zScaleFactor: number;
    private curveStyle = pathStyle()
        .strokeWidth(CURVE_WIDTH)
        .stroke(CURVE_COLOUR)
        .strokeLinecap('round')
        .get();

    private axisStyle = pathStyle()
        .strokeWidth(AXIS_WIDTH)
        .stroke(AXIS_COLOUR)
        .strokeLinecap('butt')
        .get();

    private originRectangleStyle = rectangleStyle()
        .strokeWidth(0.15)
        .stroke(AXIS_COLOUR)
        .fillOpacity(0.2)
        .fill(AXIS_COLOUR)
        .get();

    private zeroStyle = circleStyle()
        .stroke(ZERO_COLOUR)
        .strokeWidth(0.8)
        .fillOpacity(ZEROs_OPACITY)
        .get();

    constructor() {
        super();
        this._zScaleFactor = Z_LENGTH / this.config.data.tRange;
        this.build();
    }

    override config = new ModuleConfig<RiemannZetaHelixConfig>(
        {
            cameraPerspective: {
                position: { x: 3, y: -0.5, z: -9.5 },
                angleX: 10 * ONE_DEGREE,
                angleY: -115 * ONE_DEGREE,
                angleZ: 0 * ONE_DEGREE,
                fov: 60,
                type: 'Orbit',
            },
            tStart: 0,
            tRange: 30,
            precision: 200,
            sampleDensity: 20,
            animationSpeed: 0.1,
        },
        "riemannZetaHelixConfig",
        [
            CREATE.createFloatField('tStart', 'Start t', 'Start of the curve (imaginary part on the critical line)', 0, 1000),
            CREATE.createIntegerField('tRange', 'Range t', 'Length of the curve in t', 10, 50),
            CREATE.createIntegerField('precision', 'Precision', 'Number of series terms (about 200 for t > 100, 300 for t > 150)', 1, 300),
            CREATE.createIntegerField('sampleDensity', 'Sample density', 'Samples per unit of t', 2, 50),
            CREATE.createFloatField('animationSpeed', 'Animation speed', 'Advance of t per tick (0 = static, 0.04 = 1 t/s at 25 ticks/s)', 0, 1),
        ],
    );

    override backgroundColour: string = BACKGROUND_COLOUR;

    /**
     * The curve grows from t = tStart until it is tRange long, then it shifts like a FIFO buffer.
     * The head advances animationSpeed * sampleDensity samples per tick (0.04 * 20 = 0.8 samples per tick,
     * at 25 ticks per second that is 1 unit of t per second). Depends on t only; samples are cached.
     */
    public transitionToStateAt(t: number): void {
        const { animationSpeed, sampleDensity } = this.config.data;
        if (animationSpeed <= 0) return;    // static: build() already placed the full window
        this.update(Math.floor(t * animationSpeed * sampleDensity));
    }

    private build(): void {
        this.buildCurve();
        this.buildDots();
        this.buildAxis();
        this.update(this.config.data.animationSpeed > 0 ? 0 : this.segmentCount);
    }

    /** Number of segments the buffer holds. */
    private get segmentCount(): number {
        return Math.round(this.config.data.tRange * this.config.data.sampleDensity);
    }

    private buildCurve(): void {
        const count = this.segmentCount;
        for (let s = 0; s < count; s++) {
            const segment = new Path3d([Vector3.origin(), Vector3.origin()], false, true, this.curveStyle, false);
            this._segments.push(segment);
            this.paths.push(segment);
        }
        this._segmentIndex = new Array<number>(count).fill(NaN);
        this._slotZero = new Array<number | null>(count).fill(null);
        this._points = Array.from({ length: count + 1 }, () => ({ index: NaN, re: 0, im: 0, hardy: NaN }));
    }

    private buildDots(): void {
        this.circles.push(this._currentDot);
        for (let i = 0; i < MAX_ZERO_DOTS; i++) {
            const dot = new Circle3d(Vector3.origin(), ZEROS_RADIUS, this.zeroStyle, false);
            this._zeroDots.push(dot);
            this.circles.push(dot);
        }
    }

    /** The t axis (x = y = 0) from t = start of the window to its end, fixed in space. */
    private buildAxis(): void {
        const count = Math.max(1, Math.ceil(Z_LENGTH / AXIS_SEGMENT_LENGTH));
        this.paths.push(new Path3d([{ x: -1.5, y: 0, z: 0 }, { x: 1.5, y: 0, z: 0 }], false, true, this.axisStyle));
        this.paths.push(new Path3d([{ x: 0, y: -2.5, z: 0 }, { x: 0, y: 2.5, z: 0 }], false, true, this.axisStyle));
        this.paths.push(new Path3d([{ x: 0, y: -3.5, z: Z_LENGTH }, { x: 0, y: 0, z: Z_LENGTH }], false, true, this.axisStyle));
        for (let i = 0; i < count; i++) {
            const start: Vector3 = { x: 0, y: 0, z: (i * Z_LENGTH) / count };
            const end: Vector3 = { x: 0, y: 0, z: ((i + 1) * Z_LENGTH) / count };
            this.paths.push(new Path3d([start, end], false, true, this.axisStyle));
        }
        this.rectangles.push(
            new Rectangle3d(Vector3.origin(), 5, 7, { rotateX: 0, rotateY: 0, rotateZ: 0 }, this.originRectangleStyle),
            new Rectangle3d({ x: 0, y: -3.5, z: 3.75 }, 5, 7.5, { rotateX: 90, rotateY: 0, rotateZ: 0 }, this.originRectangleStyle),
        );
    }

    /**
     * Places the buffer for a head at sample index `head` (samples 0 ... head exist).
     * The oldest sample of the window sits at z = 0, every sample is `Z_PER_T / sampleDensity` further along z.
     */
    private update(head: number): void {
        const count = this.segmentCount;
        const windowStart = Math.max(0, head - count);
        const zeroTimes: number[] = [];

        for (let s = 0; s < count; s++) {
            // Each slot shows the one segment index in windowStart ... windowStart + count - 1 that is congruent to it
            const index = windowStart + this.mod(s - windowStart, count);
            const segment = this._segments[s];
            const visible = index <= head - 1;      // segment j needs samples j and j + 1

            if (visible) {
                if (this._segmentIndex[s] !== index) {
                    this.calculateSlot(s, index);
                }
                segment.path = [
                    this.toWorld(this.point(index), index - windowStart),
                    this.toWorld(this.point(index + 1), index + 1 - windowStart),
                ];

                const zeroT = this._slotZero[s];
                if (zeroT !== null) zeroTimes.push(zeroT);
            }
            segment.visible = visible;
        }

        this.placeZeroDots(zeroTimes, windowStart);
        this._currentDot.position = this.toWorld(this.point(head), head - windowStart);
    }

    /** Looks for a zero (sign change of Hardy Z) inside segment `index` and stores it with the slot. */
    private calculateSlot(slot: number, index: number): void {
        const a = this.point(index);
        const b = this.point(index + 1);
        this._slotZero[slot] = a.hardy * b.hardy < 0
            ? findZero(this.tAt(index), this.tAt(index + 1), this.config.data.precision)
            : null;
        this._segmentIndex[slot] = index;
    }

    private placeZeroDots(zeroTimes: number[], windowStart: number): void {
        const windowStartT = this.tAt(windowStart);
        this._zeroDots.forEach((dot, i) => {
            const visible = i < zeroTimes.length;
            dot.visible = visible;
            if (visible) {
                dot.position = { x: 0, y: 0, z: (zeroTimes[i] - windowStartT) * this._zScaleFactor };
            }
        });
    }

    /** zeta(1/2 + it) at sample k, calculated once and kept in the ring buffer. */
    private point(k: number): HelixPoint {
        const slot = this.mod(k, this._points.length);
        if (this._points[slot].index === k) return this._points[slot];

        const t = this.tAt(k);
        const value = zeta({ re: 0.5, im: t }, this.config.data.precision);
        const fresh: HelixPoint = {
            index: k,
            re: value.re,
            im: value.im,
            hardy: t >= HARDY_MIN_T ? hardyZFromZeta(t, value) : NaN,
        };
        this._points[slot] = fresh;
        return fresh;
    }

    /** t of sample k. */
    private tAt(k: number): number {
        return this.config.data.tStart + k / this.config.data.sampleDensity;
    }

    /** x = Re(zeta), y = Im(zeta), z = distance from the start of the window (in samples) along t. */
    private toWorld(point: HelixPoint, relativeIndex: number): Vector3 {
        return {
            x: X_DIRECTION * point.re * SPIRAL_SCALE,
            y: Y_DIRECTION * point.im * SPIRAL_SCALE,
            z: (relativeIndex / this.config.data.sampleDensity) * this._zScaleFactor,
        };
    }

    private mod(a: number, n: number): number {
        return ((a % n) + n) % n;
    }
}
