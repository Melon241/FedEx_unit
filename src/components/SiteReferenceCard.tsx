import type { Site, SiteTarget } from '../utils/siteRoute';

/**
 * Top-down map of a mapped complex (Burbank) with the pin's building filled in, so the reference
 * always names the right building. Used instead of an uploaded floor plan, which is one picture
 * for the whole complex and so cannot show which building a unit is in.
 */
export function SiteReferenceCard({
  site,
  target,
  unit,
  onUnit,
}: {
  site: Site;
  target: SiteTarget;
  /** The unit picked, or null for the whole building */
  unit: number | null;
  onUnit: (unit: number | null) => void;
}) {
  const [x0, y0, x1, y1] = [230, 0, 1262, 990];
  const [a, b, c, d] = target.rect;
  const name = target.units.length ? `Building ${target.label}` : target.label;
  const floor = unit !== null ? target.units.indexOf(unit) + 1 : 0;
  const gate = site.entrances.find((e) => e.id === 'gate');

  return (
    <div className="detail-card">
      <div className="detail-section-title">Where it is</div>
      <div className="site-ref-name">{name}</div>
      <div className="detail-label">
        {floor > 0
          ? `Unit ${unit} is on floor ${floor}.`
          : target.units.length
            ? target.units.map((u, i) => `${u} on floor ${i + 1}`).join(', ')
            : `The ${target.label.toLowerCase()} of the ${site.name}.`}
      </div>
      {target.units.length > 1 ? (
        <div className="guide-chips" role="group" aria-label="Which unit">
          {target.units.map((u, i) => (
            <button
              key={u}
              type="button"
              className={`guide-chip ${unit === u ? 'guide-chip-on' : ''}`}
              aria-pressed={unit === u}
              onClick={() => onUnit(unit === u ? null : u)}
            >
              {u} <span className="guide-chip-floor">floor {i + 1}</span>
            </button>
          ))}
        </div>
      ) : null}
      <svg
        className="site-ref-map"
        viewBox={`${x0} ${y0} ${x1 - x0} ${y1 - y0}`}
        role="img"
        aria-label={`Map of the ${site.name} with ${name} marked`}
      >
        <rect x={x0} y={y0} width={x1 - x0} height={y1 - y0} className="site-ref-ground" />
        {site.interior ? (
          <polygon points={site.interior.map((p) => p.join(',')).join(' ')} className="site-ref-court" />
        ) : null}
        <rect
          x={site.pool.fence[0]}
          y={site.pool.fence[1]}
          width={site.pool.fence[2] - site.pool.fence[0]}
          height={site.pool.fence[3] - site.pool.fence[1]}
          className="site-ref-pool"
        />
        {[...site.stacks, ...site.solids].map((s) => {
          const [p, q, r, t] = s.rect;
          if (s.id === target.id) return null;
          return <rect key={s.id} x={p} y={q} width={r - p} height={t - q} className="site-ref-bldg" />;
        })}
        {site.solids
          .filter((s) => s.label)
          .map((s) => (
            <text key={s.id} x={(s.rect[0] + s.rect[2]) / 2} y={(s.rect[1] + s.rect[3]) / 2 + 8} className="site-ref-small">
              {s.label}
            </text>
          ))}
        {gate ? (
          <text x={gate.point[0] - 4} y={gate.point[1] + 50} className="site-ref-small site-ref-end">
            GATE
          </text>
        ) : null}
        <rect x={a} y={b} width={c - a} height={d - b} className="site-ref-target" />
        <text x={(a + c) / 2} y={b > 70 ? b - 16 : d + 44} className="site-ref-label">
          {target.label}
        </text>
        <text x={x1 - 30} y={50} className="site-ref-north">
          N ↑
        </text>
      </svg>
      <div className="detail-label">The map is north up. The marked building is {name}.</div>
    </div>
  );
}
