import { ModuleConfig } from '../../../shared/config';
import { InitializeAfterConstruct } from '../../../shared/initializable';
import { ONE_DEGREE } from '../../types/constants';
import { Circle3d, circleStyle } from '../../types/shape/circle';
import { Path3d, pathStyle } from '../../types/shape/path';
import { Rectangle3d } from '../../types/shape/rectangle';
import { rectangleStyle } from '../../types/shape/rectangle/rectangle-style';
import { Vector3 } from '../../types/vector-3';
import { CREATE } from '../ui/world-config-field-creator';
import { World, WorldConfig } from '../world';
import { findZero, HARDY_MIN_T, hardyZFromZeta, MAX_T, termsForT, zeta } from './riemann-zeta.calc';

interface RiemannZetaHelixConfig extends WorldConfig {
    tStart: number;
    tRange: number;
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
const Z_LENGTH = 7.5;               // length of the curve window along z in world units, independent of tRange (z scales with it)
const SPIRAL_SCALE = 0.75;          // world units per unit of zeta, same for x and y
const X_DIRECTION = 1;              // +1: Re(zeta) along +x, -1 mirrors it
const Y_DIRECTION = 1;              // +1: Im(zeta) along +y, -1 mirrors it
const AXIS_SEGMENT_LENGTH = 1;      // the t axis is split into paths of this length (world units), so nearby parts are not hidden
const MAX_ZERO_DOTS = 40;           // size of the zero dot pool; further zeros in the window are not shown
const SEGMENTS_PER_CHUNK = 8;       // line segments per curve path (a path has one more point than that); fewer, longer paths = fewer SVG elements

// Look
const CURVE_COLOUR = '#338dc9';
const CURVE_WIDTH = 3;              // locked stroke width, does not scale with distance
const ZERO_COLOUR = '#ffffff';      // zeros are drawn as rings
const ZERO_FILL_OPACITY = 0;
const ZERO_RADIUS = 1.5;            // NOT in world units (see calibration notes), scale up for bigger dots
const CURRENT_DOT_COLOUR = '#fff';  // dot at the newest sample
const CURRENT_DOT_OPACITY = 0.8;
const CURRENT_DOT_RADIUS = 2;       // NOT in world units, see above
const AXIS_COLOUR = '#ddd';
const AXIS_WIDTH = 2;               // locked stroke width, does not scale with distance
const BACKGROUND_COLOUR = '#333';

@InitializeAfterConstruct()
export class RiemannZetaHelix extends World {

    // The curve is a pool of paths ("chunks") of SEGMENTS_PER_CHUNK segments each. Samples sit on a fixed grid
    // t = tStart + k / sampleDensity. Chunks are relative to the window: chunk c always starts at the c-th group of
    // samples counted from the old end of the buffer, and is cut off at the newest sample.
    private _chunks: Path3d[] = [];
    private _points: HelixPoint[] = [];         // ring buffer of calculated samples, indexed by k mod (segmentCount + 1)
    private _zeroIndex: number[] = [];          // ring buffer of zero lookups: segment index of each entry (NaN = none yet)
    private _zeroT: (number | null)[] = [];     // ... and t of the zero inside that segment, if any
    private _lastHead = NaN;                    // head of the last update, an unchanged head needs no work

    private _zScaleFactor: number;

    private currentDotStyle = circleStyle()
        .strokeOpacity(0)
        .fill(CURRENT_DOT_COLOUR)
        .fillOpacity(CURRENT_DOT_OPACITY)
        .get();

    private _currentDot: Circle3d = new Circle3d(Vector3.origin(), CURRENT_DOT_RADIUS, this.currentDotStyle);
    private _zeroDots: Circle3d[] = [];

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
        .fillOpacity(ZERO_FILL_OPACITY)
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
            sampleDensity: 20,
            animationSpeed: 0.1,
        },
        "riemannZetaHelixConfig",
        [
            CREATE.createFloatField('tStart', 'Start t', 'Start of the curve (imaginary part on the critical line)', 0, 700),
            CREATE.createIntegerField('tRange', 'Range t', 'Length of the curve in t', 10, 50),
            CREATE.createIntegerField('sampleDensity', 'Sample density', 'Samples per unit of t', 2, 50),
            CREATE.createFloatField('animationSpeed', 'Animation speed', 'Advance of t per tick (0 = static, 0.1 = 2.5 t/s at 25 ticks/s)', 0, 1),
        ],
    );

    override backgroundColour: string = BACKGROUND_COLOUR;

    /**
     * The curve grows from t = tStart until it is tRange long, then it shifts like a FIFO buffer.
     * The head advances animationSpeed * sampleDensity samples per tick (0.1 * 20 = 2 samples per tick,
     * at 25 ticks per second that is 2.5 units of t per second). It stops at MAX_T, where the series can no
     * longer be calculated accurately. Depends on t only; samples are cached.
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

    /** Last sample index that is still inside the range where zeta can be calculated (t <= MAX_T). */
    private get maxHead(): number {
        return Math.max(0, Math.floor((MAX_T - this.config.data.tStart) * this.config.data.sampleDensity));
    }

    private buildCurve(): void {
        const count = this.segmentCount;
        const chunkCount = Math.ceil(count / SEGMENTS_PER_CHUNK);
        for (let c = 0; c < chunkCount; c++) {
            const chunk = new Path3d([Vector3.origin(), Vector3.origin()], false, true, this.curveStyle, false);
            this._chunks.push(chunk);
            this.paths.push(chunk);
        }
        this._points = Array.from({ length: count + 1 }, () => ({ index: NaN, re: 0, im: 0, hardy: NaN }));
        this._zeroIndex = new Array<number>(count).fill(NaN);
        this._zeroT = new Array<number | null>(count).fill(null);
    }

    private buildDots(): void {
        this.circles.push(this._currentDot);
        for (let i = 0; i < MAX_ZERO_DOTS; i++) {
            const dot = new Circle3d(Vector3.origin(), ZERO_RADIUS, this.zeroStyle, false);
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
     * The oldest sample of the window sits at z = 0, every sample is `_zScaleFactor / sampleDensity` further along z.
     */
    private update(requestedHead: number): void {
        const head = Math.min(requestedHead, this.maxHead);
        if (head === this._lastHead) return;
        this._lastHead = head;

        const windowStart = Math.max(0, head - this.segmentCount);
        const length = head - windowStart;      // number of segments currently drawn

        this._chunks.forEach((chunk, c) => {
            const first = c * SEGMENTS_PER_CHUNK;
            const visible = first < length;
            if (visible) {
                const last = Math.min(first + SEGMENTS_PER_CHUNK, length);
                const path: Vector3[] = [];
                for (let relative = first; relative <= last; relative++) {
                    path.push(this.toWorld(this.point(windowStart + relative), relative));
                }
                chunk.path = path;
            }
            chunk.visible = visible;
        });

        this.placeZeroDots(this.zerosInWindow(windowStart, head), windowStart);
        this._currentDot.position = this.toWorld(this.point(head), head - windowStart);
    }

    /** t of every zero (sign change of Hardy Z) in the segments windowStart ... head - 1. */
    private zerosInWindow(windowStart: number, head: number): number[] {
        const zeros: number[] = [];
        for (let index = windowStart; index < head; index++) {
            const zeroT = this.zeroIn(index);
            if (zeroT !== null) zeros.push(zeroT);
        }
        return zeros;
    }

    /** Zero inside segment `index`, looked up once and kept in the ring buffer. */
    private zeroIn(index: number): number | null {
        const slot = this.mod(index, this._zeroIndex.length);
        if (this._zeroIndex[slot] !== index) {
            const a = this.point(index);
            const b = this.point(index + 1);
            const tEnd = this.tAt(index + 1);
            this._zeroT[slot] = a.hardy * b.hardy < 0
                ? findZero(this.tAt(index), tEnd, a.hardy, b.hardy, termsForT(tEnd))
                : null;
            this._zeroIndex[slot] = index;
        }
        return this._zeroT[slot];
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

    /** zeta(1/2 + it) at sample k, calculated once and kept in the ring buffer. The term count grows with t. */
    private point(k: number): HelixPoint {
        const slot = this.mod(k, this._points.length);
        if (this._points[slot].index === k) return this._points[slot];

        const t = this.tAt(k);
        const value = zeta({ re: 0.5, im: t }, termsForT(t));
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
