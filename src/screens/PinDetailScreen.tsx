import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from '../hooks/useLocation';
import { usePinStepDetails } from '../hooks/usePinStepDetails';
import { AuthImage } from '../components/AuthImage';
import { PinPlanCard } from '../components/PinPlanCard';
import { SiteReferenceCard } from '../components/SiteReferenceCard';
import { floorAt } from '../utils/siteRoute';
import { complexOfPin } from '../utils/siteModel';
import { unitFloors } from '../utils/unitFloors';
import { bearingDegrees, cardinalDirection, distanceMeters, formatDistance } from '../utils/geo';
import type { Pin } from '../api/pins';
import { createDeleteRequest } from '../api/requests';

type PinDetailScreenProps = {
  pin: Pin;
  role: 'admin' | 'driver';
  /** Unit picked in search (47 of "47 · 48"), shown with its floor */
  initialUnit?: number | null;
  onClose: () => void;
};

type Step = {
  key: string;
  title: string;
  custom?: boolean;
};

const ARRIVAL_RADIUS_METERS = 20;
const NEW_STEP_TARGET = '__new-step__';

export const PinDetailScreen = ({ pin, role, initialUnit = null, onClose }: PinDetailScreenProps) => {
  // A building of a mapped complex: the reference is the site map, not an uploaded plan
  const mapped = useMemo(() => complexOfPin(pin), [pin]);
  const siteTarget = mapped?.target ?? null;
  // Units in the pin name with their floors: from the complex's plan, else the lower number is floor 1
  const floors = useMemo(
    () =>
      siteTarget?.building
        ? siteTarget.units.map((u, i) => ({ unit: u, floor: floorAt(siteTarget, i) }))
        : unitFloors(pin.name),
    [pin.name, siteTarget]
  );
  const [unit, setUnit] = useState<number | null>(() => {
    if (initialUnit !== null && floors.some((f) => f.unit === initialUnit)) return initialUnit;
    if (floors.length === 1) return floors[0].unit;
    const floor = Number(pin.floor);
    return Number.isInteger(floor) && floor >= 1 ? (floors.find((f) => f.floor === floor)?.unit ?? null) : null;
  });
  const unitFloor = floors.find((f) => f.unit === unit)?.floor ?? null;
  const { location, errorMsg } = useLocation();
  const {
    ready,
    error: stepsError,
    customSteps,
    stepOrder,
    getTitle,
    getPhotoUri,
    setTitle,
    resetTitle,
    addStep,
    syncStepOrder,
    moveStep,
    removeStep,
    uploadPhotoFile,
    removePhoto,
    pending,
    suggestChange,
  } = usePinStepDetails(pin.id, role);
  const isDriver = role === 'driver';

  const [pendingStep, setPendingStep] = useState<string | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [newStepKey, setNewStepKey] = useState<string | null>(null);
  const [activePhotoStep, setActivePhotoStep] = useState(0);
  const [photoViewerOpen, setPhotoViewerOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const uploadTargetStepRef = useRef<string | null>(null);
  const [titleDrafts, setTitleDrafts] = useState<Record<string, string>>({});
  const [newStepTitle, setNewStepTitle] = useState('');
  const [newStepPhoto, setNewStepPhoto] = useState<File | null>(null);
  const [sending, setSending] = useState(false);
  const [changeNotice, setChangeNotice] = useState<string | null>(null);

  const coords = { latitude: pin.latitude, longitude: pin.longitude };
  const userCoords = location
    ? { latitude: location.coords.latitude, longitude: location.coords.longitude }
    : null;

  const distance = userCoords ? distanceMeters(userCoords, coords) : null;
  const bearing = userCoords ? bearingDegrees(userCoords, coords) : null;

  const generatedSteps = useMemo<Step[]>(() => {
    if (!userCoords || distance == null || bearing == null) {
      return [
        { key: 'enable-location', title: 'Turn on location access' },
        { key: 'open-maps', title: `Search for "${pin.name}" in your maps app` },
        {
          key: 'find-place',
          title: pin.address ? `Go to ${pin.address}` : 'Follow the pin marker',
        },
        { key: 'arrive', title: 'Arrive next to the pin' },
      ];
    }

    const direction = cardinalDirection(bearing);
    const distanceLabel = formatDistance(distance);

    if (distance <= ARRIVAL_RADIUS_METERS) {
      return [
        { key: 'arrived', title: 'You are here' },
        { key: 'look-around', title: `Look around for "${pin.name}"` },
        {
          key: 'confirm',
          title: pin.address ? `Confirm you are near ${pin.address}` : 'Confirm the exact spot',
        },
      ];
    }

    return [
      { key: 'start', title: 'Start from your current location' },
      { key: 'head', title: `Head ${direction} for about ${distanceLabel}` },
      {
        key: 'address',
        title: pin.address ? `Continue toward ${pin.address}` : 'Follow the pin marker',
      },
      {
        key: 'notes',
        title: pin.notes?.trim() ? `Keep in mind: ${pin.notes.trim()}` : 'Check the map often',
      },
      { key: 'arrive', title: `Arrive within ${ARRIVAL_RADIUS_METERS} m of the pin` },
    ];
  }, [bearing, distance, pin.address, pin.name, pin.notes, userCoords]);

  const baseSteps = useMemo<Step[]>(
    () => [
      ...generatedSteps,
      ...customSteps.map((key) => ({ key, title: 'New step', custom: true })),
    ],
    [customSteps, generatedSteps]
  );

  const steps = useMemo<Step[]>(() => {
    const byKey = new Map(baseSteps.map((step) => [step.key, step]));
    const ordered = stepOrder
      .map((key) => byKey.get(key))
      .filter((step): step is Step => Boolean(step));
    const missing = baseSteps.filter((step) => !stepOrder.includes(step.key));
    return [...ordered, ...missing];
  }, [baseSteps, stepOrder]);

  useEffect(() => {
    if (ready) syncStepOrder(baseSteps.map((step) => step.key));
  }, [baseSteps, ready, syncStepOrder]);

  useEffect(() => {
    setActivePhotoStep((prev) => Math.min(prev, Math.max(0, steps.length - 1)));
  }, [steps.length]);

  const scrollToStep = (index: number) => {
    const clamped = Math.max(0, Math.min(index, steps.length - 1));
    setActivePhotoStep(clamped);
  };

  const sendTitle = async (stepKey: string) => {
    const title = (titleDrafts[stepKey] ?? '').trim();
    if (!title) return;
    setSending(true);
    setPhotoError(null);
    try {
      await suggestChange({ stepKey, title });
      setTitleDrafts((prev) => {
        const next = { ...prev };
        delete next[stepKey];
        return next;
      });
      setChangeNotice('Text sent to the admin for approval.');
    } catch (err) {
      setPhotoError(err instanceof Error ? err.message : 'Could not send the change.');
    } finally {
      setSending(false);
    }
  };

  const sendNewStep = async () => {
    const title = newStepTitle.trim();
    if (!title) return;
    setSending(true);
    setPhotoError(null);
    try {
      const stepKey = `custom-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      await suggestChange({ stepKey, isNewStep: true, title, photo: newStepPhoto ?? undefined });
      setNewStepTitle('');
      setNewStepPhoto(null);
      setChangeNotice('New step sent to the admin for approval.');
    } catch (err) {
      setPhotoError(err instanceof Error ? err.message : 'Could not send the step.');
    } finally {
      setSending(false);
    }
  };

  const handleAddStep = () => {
    const key = addStep();
    setNewStepKey(key);
    setTimeout(() => scrollToStep(steps.length), 50);
  };

  const triggerPhotoUpload = (stepKey: string) => {
    setPhotoError(null);
    uploadTargetStepRef.current = stepKey;
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
      fileInputRef.current.click();
    }
  };

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    const stepKey = uploadTargetStepRef.current;
    if (!file || !stepKey) return;

    if (stepKey === NEW_STEP_TARGET) {
      setNewStepPhoto(file);
      return;
    }

    setPendingStep(stepKey);
    setPhotoError(null);
    try {
      if (isDriver) {
        await suggestChange({ stepKey, photo: file });
        setChangeNotice('Photo sent to the admin for approval. Others still see the current one.');
      } else {
        await uploadPhotoFile(stepKey, file);
      }
    } catch (err) {
      setPhotoError(err instanceof Error ? err.message : 'Could not upload the photo.');
    } finally {
      setPendingStep(null);
    }
  };

  const cameraBusy = pendingStep != null;
  const activeStep = steps[activePhotoStep] ?? steps[0];
  const activePhotoUri = activeStep ? getPhotoUri(activeStep.key) : undefined;
  const pendingForActive = activeStep ? pending.filter((p) => p.stepKey === activeStep.key) : [];
  const newStepsWaiting = pending.filter((p) => p.isNewStep);

  return (
    <div className="detail-container">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        capture="environment"
        style={{ display: 'none' }}
        onChange={(e) => void handleFileChange(e)}
      />

      <div className="detail-header">
        <button type="button" onClick={onClose} className="detail-back-btn">
          ‹ Map
        </button>
        <div className="detail-header-title">{pin.name}</div>
        <div className="detail-header-spacer" />
      </div>

      <div className="detail-content">
        <div className="detail-card">
          <div className="detail-section-title">Location details</div>

          <div className="detail-label">Name</div>
          <div className="detail-value">{pin.name}</div>

          {unit !== null && floors.length > 1 ? (
            <>
              <div className="detail-label">Your unit</div>
              <div className="detail-value detail-unit">
                Unit {unit}, floor {unitFloor}
              </div>
            </>
          ) : null}

          {floors.length > 1 ? (
            <>
              <div className="detail-label">Floors</div>
              <div className="detail-value">
                {floors.map((f) => `${f.unit} on floor ${f.floor}`).join(', ')}
              </div>
            </>
          ) : null}

          <div className="detail-label">Address</div>
          <div className="detail-value">{pin.address?.trim() || 'No address saved'}</div>

          <div className="detail-label">Notes</div>
          <div className="detail-value">{pin.notes?.trim() || 'No notes saved'}</div>

          {role === 'driver' ? (
            <button
              type="button"
              onClick={async () => {
                try {
                  await createDeleteRequest(pin.id);
                  setStatusNotice('Delete request sent to admin.');
                } catch (e) {
                  setPhotoError(e instanceof Error ? e.message : 'Could not send request');
                }
              }}
              className="request-delete-btn"
            >
              Request pin deletion
            </button>
          ) : null}
          {statusNotice ? <div className="info-notice">{statusNotice}</div> : null}
        </div>

        {mapped && siteTarget ? (
          <SiteReferenceCard site={mapped.complex.site} target={siteTarget} unit={unit} onUnit={setUnit} />
        ) : (
          <PinPlanCard pinId={pin.id} role={role} />
        )}

        <div className="detail-card summary-card">
          <div className="detail-section-title">From your location</div>
          {distance != null && bearing != null ? (
            <>
              <div className="summary-distance">{formatDistance(distance)}</div>
              <div className="summary-text">
                {cardinalDirection(bearing)} ({Math.round(bearing)}°) from where you are now
              </div>
            </>
          ) : (
            <div className="summary-text">{errorMsg ?? 'Waiting for your current location…'}</div>
          )}
        </div>

        <div className="steps-header-row">
          <div className="steps-heading">Steps to get there</div>
          <div className="steps-count">
            {activePhotoStep + 1}/{steps.length}
          </div>
        </div>
        <div className="steps-hint">
          {isDriver
            ? 'Tap Photo on a step to see its picture. Your changes are sent to an admin, and others see them once approved.'
            : 'Tap Photo on a step to see its picture. Use the arrows to reorder.'}
        </div>

        {photoError || stepsError ? (
          <div className="error-banner">{photoError ?? stepsError}</div>
        ) : null}
        {changeNotice ? <div className="info-notice">{changeNotice}</div> : null}

        <div className="detail-card">
          <div className="carousel-nav-row">
            <button
              type="button"
              className="step-control-btn"
              disabled={activePhotoStep <= 0}
              onClick={() => scrollToStep(activePhotoStep - 1)}
            >
              ‹ Prev
            </button>
            <div className="carousel-indicator">
              Step {activePhotoStep + 1} of {steps.length}
            </div>
            <button
              type="button"
              className="step-control-btn"
              disabled={activePhotoStep >= steps.length - 1}
              onClick={() => scrollToStep(activePhotoStep + 1)}
            >
              Next ›
            </button>
          </div>

          {activePhotoUri ? (
            <button
              type="button"
              className="photo-preview-btn"
              onClick={() => setPhotoViewerOpen(true)}
            >
              <AuthImage
                src={activePhotoUri}
                alt={`Step ${activePhotoStep + 1}`}
                className="step-photo"
              />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => activeStep && triggerPhotoUpload(activeStep.key)}
              disabled={cameraBusy || !ready || !activeStep}
              className="photo-placeholder"
            >
              {pendingStep === activeStep?.key ? 'Uploading…' : 'Add a photo of this step'}
            </button>
          )}

          <div className="photo-caption">
            <div className="photo-caption-step">Step {activePhotoStep + 1}</div>
            <div className="photo-caption-text">
              {activeStep ? getTitle(activeStep.key, activeStep.title) : ''}
            </div>
          </div>

          {pendingForActive.length > 0 ? (
            <div className="pending-note" role="status">
              {pendingForActive.some((p) => p.photoUri)
                ? 'Your new photo is waiting for approval. Others still see the current one.'
                : 'Your change is waiting for approval.'}
              {pendingForActive.map((p) =>
                p.photoUri ? (
                  <AuthImage key={p.id} src={p.photoUri} alt="Your photo, waiting" className="pending-thumb" />
                ) : null
              )}
            </div>
          ) : null}

          <div className="photo-actions">
            <button
              type="button"
              onClick={() => activeStep && triggerPhotoUpload(activeStep.key)}
              disabled={cameraBusy || !ready || !activeStep}
              className="photo-action-btn"
            >
              {pendingStep === activeStep?.key
                ? 'Uploading…'
                : isDriver
                  ? activePhotoUri
                    ? 'Suggest a new photo'
                    : 'Suggest a photo'
                  : activePhotoUri
                    ? 'Replace photo'
                    : 'Take or upload photo'}
            </button>
            {activePhotoUri && activeStep && !isDriver ? (
              <button
                type="button"
                onClick={() => {
                  if (window.confirm("Remove this photo? This can't be undone.")) {
                    void removePhoto(activeStep.key);
                  }
                }}
                disabled={cameraBusy || !ready}
                className="photo-action-btn remove-photo-btn"
              >
                Remove photo
              </button>
            ) : null}
          </div>
        </div>

        {steps.map((step, index) => {
          const isActive = index === activePhotoStep;
          return (
            <div
              key={step.key}
              className={`detail-card ${isActive ? 'active-step-card' : ''}`}
            >
              <div className="step-header">
                <div className="step-number">{index + 1}</div>
{isDriver ? (
                  <input
                    type="text"
                    className="step-title-input"
                    value={titleDrafts[step.key] ?? getTitle(step.key, step.title)}
                    onChange={(e) =>
                      setTitleDrafts((prev) => ({ ...prev, [step.key]: e.target.value }))
                    }
                    onFocus={() => scrollToStep(index)}
                    disabled={!ready || sending}
                    maxLength={200}
                    aria-label={`Text for step ${index + 1}`}
                  />
                ) : (
                  <input
                    type="text"
                    className="step-title-input"
                    value={getTitle(step.key, step.title)}
                    onChange={(e) => setTitle(step.key, e.target.value)}
                    onFocus={() => scrollToStep(index)}
                    onBlur={() => {
                      if (!getTitle(step.key, step.title).trim()) resetTitle(step.key);
                      if (newStepKey === step.key) setNewStepKey(null);
                    }}
                    disabled={!ready}
                    autoFocus={step.key === newStepKey}
                    placeholder="Step title"
                    aria-label={`Title for step ${index + 1}`}
                  />
                )}
              </div>
              <div className="step-controls">
                {!isDriver ? (
                  <>
                <button
                  type="button"
                  onClick={() => {
                    moveStep(step.key, -1);
                    if (isActive) scrollToStep(index - 1);
                  }}
                  disabled={!ready || index === 0}
                  className="step-control-btn"
                  aria-label={`Move step ${index + 1} up`}
                >
                  ↑
                </button>
                <button
                  type="button"
                  onClick={() => {
                    moveStep(step.key, 1);
                    if (isActive) scrollToStep(index + 1);
                  }}
                  disabled={!ready || index === steps.length - 1}
                  className="step-control-btn"
                  aria-label={`Move step ${index + 1} down`}
                >
                  ↓
                </button>
                  </>
                ) : null}
                <button
                  type="button"
                  onClick={() => scrollToStep(index)}
                  className="step-control-btn"
                >
                  Photo
                </button>
                {step.custom && !isDriver ? (
                  <button
                    type="button"
                    onClick={() => {
                        if (window.confirm("Remove this step and its photo? This can't be undone.")) {
                          void removeStep(step.key);
                        }
                      }}
                    className="step-control-btn remove-step-btn"
                  >
                    Remove step
                  </button>
                ) : null}
              </div>
              {isDriver &&
              titleDrafts[step.key] !== undefined &&
              titleDrafts[step.key].trim() !== getTitle(step.key, step.title).trim() ? (
                <button
                  type="button"
                  className="send-change-btn"
                  disabled={sending || !titleDrafts[step.key].trim()}
                  onClick={() => void sendTitle(step.key)}
                >
                  Send text for approval
                </button>
              ) : null}
            </div>
          );
        })}

        {isDriver ? (
          <div className="detail-card">
            <div className="detail-section-title">Suggest a new step</div>
            <input
              type="text"
              className="step-title-input"
              placeholder="Describe the step"
              aria-label="Text for a new step"
              value={newStepTitle}
              maxLength={200}
              disabled={!ready || sending}
              onChange={(e) => setNewStepTitle(e.target.value)}
            />
            <div className="photo-actions">
              <button
                type="button"
                className="photo-action-btn"
                disabled={!ready || sending}
                onClick={() => triggerPhotoUpload(NEW_STEP_TARGET)}
              >
                {newStepPhoto ? 'Photo added. Change it' : 'Add a photo (optional)'}
              </button>
              <button
                type="button"
                className="photo-action-btn send-change-btn"
                disabled={!ready || sending || !newStepTitle.trim()}
                onClick={() => void sendNewStep()}
              >
                {sending ? 'Sending…' : 'Send for approval'}
              </button>
            </div>
            {newStepsWaiting.map((p) => (
              <div key={p.id} className="pending-note" role="status">
                Waiting for approval: {p.title}
                {p.photoUri ? (
                  <AuthImage src={p.photoUri} alt="Your photo, waiting" className="pending-thumb" />
                ) : null}
              </div>
            ))}
          </div>
        ) : (
          <button
            type="button"
            onClick={handleAddStep}
            disabled={!ready}
            className="add-step-btn"
          >
            + Add step
          </button>
        )}

        <div className="detail-disclaimer">
          Steps are estimated from your current position and compass bearing. They do not include
          live traffic or turn-by-turn road routing.
        </div>
      </div>

      {photoViewerOpen ? (
        <div className="viewer-overlay">
          <div className="viewer-header">
            <button
              type="button"
              onClick={() => setPhotoViewerOpen(false)}
              className="viewer-close-btn"
            >
              Close
            </button>
            <div className="viewer-count">
              {activePhotoStep + 1}/{steps.length}
            </div>
          </div>

          <div className="viewer-body">
            <button
              type="button"
              className="viewer-nav-btn"
              aria-label="Previous step"
              disabled={activePhotoStep <= 0}
              onClick={() => scrollToStep(activePhotoStep - 1)}
            >
              ‹
            </button>
            {activePhotoUri ? (
              <AuthImage
                src={activePhotoUri}
                alt={`Full screen step ${activePhotoStep + 1}`}
                className="viewer-photo"
              />
            ) : (
              <div className="viewer-placeholder">No picture for this step</div>
            )}
            <button
              type="button"
              className="viewer-nav-btn"
              aria-label="Next step"
              disabled={activePhotoStep >= steps.length - 1}
              onClick={() => scrollToStep(activePhotoStep + 1)}
            >
              ›
            </button>
          </div>

          <div className="viewer-caption">
            <div className="viewer-caption-step">Step {activePhotoStep + 1}</div>
            <div className="viewer-caption-text">
              {activeStep ? getTitle(activeStep.key, activeStep.title) : ''}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
};
