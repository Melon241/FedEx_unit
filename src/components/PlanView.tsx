import type { MouseEvent } from 'react';
import { AuthImage } from './AuthImage';
import type { PlanMark } from '../api/plans';

/** A floor plan picture with the room marked on it. A reference image only. */
export function PlanView({
  imageUrl,
  mark,
  onPick,
}: {
  imageUrl: string;
  mark: PlanMark | null;
  /** Admin only: tap the picture to place the mark */
  onPick?: (mark: PlanMark) => void;
}) {
  const pick = (e: MouseEvent<HTMLDivElement>) => {
    if (!onPick) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const x = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const y = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height));
    onPick({ x, y });
  };
  return (
    <div className={`plan-view ${onPick ? 'plan-view-pick' : ''}`} onClick={pick}>
      <AuthImage src={imageUrl} alt="Floor plan" className="plan-img" draggable={false} />
      {mark ? (
        <span
          className="plan-mark"
          style={{ left: `${mark.x * 100}%`, top: `${mark.y * 100}%` }}
          role="img"
          aria-label="This room"
        />
      ) : null}
    </div>
  );
}
