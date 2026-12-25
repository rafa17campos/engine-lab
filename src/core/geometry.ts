/** Slider-crank kinematics. Angle 0 = TDC at the start of expansion (firing TDC). */
export class CylinderGeometry {
  readonly pistonArea: number;
  readonly displaced: number;
  readonly clearance: number;
  private readonly a: number;

  constructor(
    readonly bore: number,
    readonly stroke: number,
    readonly rod: number,
    readonly compressionRatio: number,
  ) {
    this.pistonArea = (Math.PI / 4) * bore * bore;
    this.displaced = this.pistonArea * stroke;
    this.clearance = this.displaced / (compressionRatio - 1);
    this.a = stroke / 2;
  }

  /** Piston distance from TDC, m. */
  pistonTravel(deg: number): number {
    const th = (deg * Math.PI) / 180;
    const s = Math.sin(th);
    // max(.., 0) keeps an impossible rod (shorter than the crank throw) finite; diagnostics flag it
    return this.a + this.rod - (this.a * Math.cos(th) + Math.sqrt(Math.max(this.rod * this.rod - this.a * this.a * s * s, 0)));
  }

  volume(deg: number): number {
    return this.clearance + this.pistonArea * this.pistonTravel(deg);
  }

  /** dV/dtheta in m^3 per degree. */
  dVdTheta(deg: number): number {
    const th = (deg * Math.PI) / 180;
    const s = Math.sin(th), c = Math.cos(th);
    const ds = this.a * s * (1 + (this.a * c) / Math.sqrt(Math.max(this.rod * this.rod - this.a * this.a * s * s, 1e-12)));
    return (this.pistonArea * ds * Math.PI) / 180;
  }

  /** Volume, m^3, and dV/dtheta, m^3 per degree, from one sine and cosine. */
  volumeAndRate(deg: number, out: { V: number; dV: number }): void {
    const th = (deg * Math.PI) / 180;
    const s = Math.sin(th), c = Math.cos(th);
    const root = Math.sqrt(Math.max(this.rod * this.rod - this.a * this.a * s * s, 1e-12));
    out.V = this.clearance + this.pistonArea * (this.a + this.rod - (this.a * c + root));
    out.dV = (this.pistonArea * (this.a * s * (1 + (this.a * c) / root)) * Math.PI) / 180;
  }

  /** Heat transfer area: head + piston crown + exposed liner. */
  wallArea(volume: number): number {
    return 2 * this.pistonArea + (4 * volume) / this.bore;
  }

  /** Wall area averaged over a revolution, m2. */
  meanWallArea(): number {
    let s = 0;
    for (let i = 0; i < 360; i++) s += this.wallArea(this.volume(i));
    return s / 360;
  }
}

/** Wrap an angle into [-180, 540): one four-stroke cycle starting at intake BDC. */
export function wrapCycle(deg: number): number {
  return ((((deg + 180) % 720) + 720) % 720) - 180;
}
