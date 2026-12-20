import { floorAt, floorOfUnit, targetName, type Site, type SiteTarget } from '../utils/siteRoute';

/**
 * Top-down map of a mapped complex (Burbank, Avalon) with the pin's building filled in, so the reference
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
  const [x0, y0, x1, y1] = site.mapBox ?? [230, 0, 1262, 990];
  // Text and line sizes are set for the Burbank map; other maps scale them
  const k = (x1 - x0) / 1032;
  const [a, b, c, d] = target.rect;
  const name = targetName(target);
  const floor = floorOfUnit(target, unit);
  const up = site.upBearing ?? 0;
  const gate = site.entrances.find((e) => e.id === 'gate');

  return (
    <div className="detail-card">
      <div className="detail-section-title">Where it is</div>
      <div className="site-ref-name">{name}</div>
      <div className="detail-label">
        {floor > 0
          ? `Unit ${unit} is on floor ${floor}${target.where ? `, ${target.where}` : ''}.`
          : target.units.length
            ? target.units.map((u, i) => `${u} on floor ${floorAt(target, i)}`).join(', ')
            : target.building
              ? `${site.name}. Type the unit number in search to see which end it is at.`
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
              {u} <span className="guide-chip-floor">floor {floorAt(target, i)}</span>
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
        {site.buildings?.map((bd) => (
          <text key={bd.id} x={bd.label[0]} y={bd.label[1] + 5} className="site-ref-small" style={{ fontSize: 17, strokeWidth: 4 }}>
            {bd.id}
          </text>
        ))}
        {site.solids
          .filter((s) => s.label)
          .map((s) => (
            <text key={s.id} x={(s.rect[0] + s.rect[2]) / 2} y={(s.rect[1] + s.rect[3]) / 2 + 8} className="site-ref-small">
              {s.label}
            </text>
          ))}
        {gate ? (
          site.buildings ? (
            <text x={gate.point[0]} y={gate.point[1] + 14} className="site-ref-small" style={{ fontSize: 13, strokeWidth: 3 }}>
              ENTRANCE
            </text>
          ) : (
            <text x={gate.point[0] - 4} y={gate.point[1] + 50} className="site-ref-small site-ref-end">
              GATE
            </text>
          )
        ) : null}
        <rect x={a} y={b} width={c - a} height={d - b} className="site-ref-target" style={{ strokeWidth: 6 * k }} />
        <text
          x={(a + c) / 2}
          y={b > y0 + 70 * k ? b - 16 * k : d + 44 * k}
          className="site-ref-label"
          style={{ fontSize: 46 * k, strokeWidth: 10 * k }}
        >
          {floor > 0 && target.building ? unit : target.label}
        </text>
        <g transform={`translate(${x1 - (up ? 45 : 50) * k} ${(up ? y1 - 60 * k : y0 + 50 * k)}) rotate(${-up}) scale(${k})`}>
          <text y={12} className="site-ref-north">
            {up ? '↑' : 'N ↑'}
          </text>
        </g>
        {up ? (
          <text x={x1 - 85 * k} y={y1 - 48 * k} className="site-ref-north" style={{ fontSize: 34 * k, strokeWidth: 6 * k }}>
            N
          </text>
        ) : null}
      </svg>
      <div className="detail-label">
        {up ? 'Ventura Blvd is at the bottom of the map, the hill at the top.' : 'The map is north up.'} The marked{' '}
        {target.building && target.units.length ? `spot is in ${name}` : `building is ${name}`}.
      </div>
    </div>
  );
}
