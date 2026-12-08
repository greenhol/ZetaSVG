export type Complex = { re: number; im: number; };

// Distance from 0 below which 1 - 2^(1-s) is treated as zero (division would be unreliable)
const DENOMINATOR_EPSILON = 1e-9;
// Tiny shift of Im(s) used to step off the removable singularities s = 1 + 2*pi*i*k / ln(2), k != 0
const IM_NUDGE = 1e-7;

const abs = (z: Complex): number => Math.hypot(z.re, z.im);

// real base raised to a complex exponent: r^w = r^a (cos(b ln r) + i sin(b ln r))
const realPow = (r: number, w: Complex): Complex => {
    const magnitude = r ** w.re;
    const angle = w.im * Math.log(r);
    return { re: magnitude * Math.cos(angle), im: magnitude * Math.sin(angle) };
};

const div = (z: Complex, w: Complex): Complex => {
    const m = w.re ** 2 + w.im ** 2;
    return {
        re: (z.re * w.re + z.im * w.im) / m,
        im: (z.im * w.re - z.re * w.im) / m,
    };
};

/**
 * Riemann zeta function via the globally convergent Hasse series:
 *
 *   zeta(s) = 1 / (1 - 2^(1-s)) * sum_{n=0}^{terms-1} 2^-(n+1) * sum_{k=0}^{n} (-1)^k * C(n,k) * (k+1)^-s
 *
 * @param s     point in the complex plane
 * @param terms number of outer series terms (higher = more accurate, needed for large |Im(s)|)
 */
export const zeta = (s: Complex, terms: number = 100): Complex => {
    // Pole
    if (s.re === 1 && s.im === 0) return { re: Infinity, im: 0 };

    // d = 1 - 2^(1-s)
    const p = realPow(2, { re: 1 - s.re, im: -s.im });
    const d: Complex = { re: 1 - p.re, im: -p.im };

    // Numerically 0/0 close to s = 1 + 2*pi*i*k / ln(2): step slightly aside
    if (abs(d) < DENOMINATOR_EPSILON) return zeta({ re: s.re, im: s.im + IM_NUDGE }, terms);

    // (k+1)^-s for all k, computed once per point
    const negS: Complex = { re: -s.re, im: -s.im };
    const powers: Complex[] = Array.from({ length: terms }, (_, k) => realPow(k + 1, negS));

    // Plain number accumulators instead of Complex objects: this loop runs terms^2 / 2 times per point
    let sumRe = 0;
    let sumIm = 0;
    for (let n = 0; n < terms; n++) {
        let innerRe = 0;
        let innerIm = 0;
        let binomial = 1; // C(n,k), updated incrementally
        for (let k = 0; k <= n; k++) {
            const signed = k % 2 === 0 ? binomial : -binomial;
            innerRe += signed * powers[k].re;
            innerIm += signed * powers[k].im;
            binomial = (binomial * (n - k)) / (k + 1);
        }
        const weight = 1 / 2 ** (n + 1);
        sumRe += weight * innerRe;
        sumIm += weight * innerIm;
    }

    return div({ re: sumRe, im: sumIm }, d);
};

/** |zeta(s)| */
export const zetaAbs = (s: Complex, terms: number = 100): number => abs(zeta(s, terms));

// ---------------------------------------------------------------------------------------------
// Hardy Z-function (real-valued on the critical line Re(s) = 1/2); its sign changes mark the zeros
// ---------------------------------------------------------------------------------------------

/** Smallest t for which the asymptotic series of theta is accurate enough. */
export const HARDY_MIN_T = 10;

// Refinement steps for a zero inside one sample interval (Illinois regula falsi, converges within a few steps
// because Hardy Z is nearly linear across a small interval)
const ZERO_REFINEMENTS = 6;

// Terms of the Hasse series needed for zeta(1/2 + it): grows about linearly with t (measured, with some margin)
const TERMS_PER_T = 1.2;
const TERMS_OFFSET = 50;
// Binomial coefficients and 2^(n+1) overflow a double at about 1030 terms
export const MAX_TERMS = 1000;
/** Largest t for which zeta(1/2 + it) can still be calculated accurately. */
export const MAX_T = (MAX_TERMS - TERMS_OFFSET) / TERMS_PER_T;

/** Number of series terms to use for zeta(1/2 + it). */
export const termsForT = (t: number): number =>
    Math.min(MAX_TERMS, Math.ceil(TERMS_PER_T * Math.abs(t) + TERMS_OFFSET));

// Riemann–Siegel theta via its asymptotic series; accurate for t >~ 10
export const theta = (t: number): number =>
    t / 2 * Math.log(t / (2 * Math.PI))
    - t / 2 - Math.PI / 8
    + 1 / (48 * t) + 7 / (5760 * t ** 3)
    + 31 / (80640 * t ** 5);

/** Hardy Z from an already calculated zeta(1/2 + it): Re(e^{i*theta} * zeta), the imaginary part is ~0. */
export const hardyZFromZeta = (t: number, z: Complex): number =>
    Math.cos(theta(t)) * z.re - Math.sin(theta(t)) * z.im;

/** Hardy Z-function, real-valued on the critical line. */
export const hardyZ = (t: number, terms: number = 100): number =>
    hardyZFromZeta(t, zeta({ re: 0.5, im: t }, terms));

/**
 * Refines the zero of Hardy Z between `from` and `to`, where zFrom and zTo are Hardy Z at these points
 * and have opposite signs.
 */
export const findZero = (from: number, to: number, zFrom: number, zTo: number, terms: number): number => {
    let a = from;
    let b = to;
    let fa = zFrom;
    let fb = zTo;
    let side = 0;
    let c = (a + b) / 2;

    for (let i = 0; i < ZERO_REFINEMENTS; i++) {
        c = (a * fb - b * fa) / (fb - fa);
        const fc = hardyZ(c, terms);
        if (fc * fb > 0) {
            b = c;
            fb = fc;
            if (side === -1) fa /= 2;
            side = -1;
        } else if (fa * fc > 0) {
            a = c;
            fa = fc;
            if (side === 1) fb /= 2;
            side = 1;
        } else {
            return c;
        }
    }
    return c;
};