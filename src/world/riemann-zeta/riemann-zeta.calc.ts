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