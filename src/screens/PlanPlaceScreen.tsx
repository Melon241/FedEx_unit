import { useMemo, useState } from 'react';
import type { Pin } from '../api/pins';
import { SiteReferenceCard } from '../components/SiteReferenceCard';
import { complexOfPin } from '../utils/siteModel';

/**
 * "Where it is" for a place known from a complex's community plan (Avalon): the site map with the
 * unit marked. It is not a saved pin, so there are no notes, photos or edits.
 */
export function PlanPlaceScreen({
  pin,
  initialUnit,
  onGuide,
  onClose,
}: {
  pin: Pin;
  initialUnit: number | null;
  onGuide: (unit: number | null) => void;
  onClose: () => void;
}) {
  const mapped = useMemo(() => complexOfPin(pin), [pin]);
  const [unit, setUnit] = useState<number | null>(initialUnit ?? mapped?.target.unit ?? null);
  return (
    <div className="guide-container">
      <div className="guide-header">
        <div className="guide-room">{pin.name}</div>
        {pin.address ? <div className="guide-place">{pin.address}</div> : null}
      </div>
      {mapped ? (
        <div className="plan-place-card">
          <SiteReferenceCard site={mapped.complex.site} target={mapped.target} unit={unit} onUnit={setUnit} />
        </div>
      ) : null}
      <div className="guide-actions plan-place-actions">
        <button type="button" className="guide-btn guide-btn-main" onClick={() => onGuide(unit)}>
          Guide me
        </button>
        <button type="button" className="guide-btn" onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  );
}
