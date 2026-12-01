import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from '../hooks/useLocation';
import { usePinStepDetails } from '../hooks/usePinStepDetails';
import { bearingDegrees, cardinalDirection, distanceMeters, formatDistance } from '../utils/geo';
import type { Pin } from '../api/pins';
import { createDeleteRequest } from '../api/requests';

type PinDetailScreenProps = {
  pin: Pin;
  role: 'admin' | 'driver';
  onClose: () => void;
};

type Step = {
  key: string;
  title: string;
  custom?: boolean;
};

const ARRIVAL_RADIUS_METERS = 20;

export const PinDetailScreen = ({ pin, role, onClose }: PinDetailScreenProps) => {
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
  } = usePinStepDetails(pin.id);

  const [pendingStep, setPendingStep] = useState<string | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [newStepKey, setNewStepKey] = useState<string | null>(null);
  const [activePhotoStep, setActivePhotoStep] = useState(0);
  const [photoViewerOpen, setPhotoViewerOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const uploadTargetStepRef = useRef<string | null>(null);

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

    setPendingStep(stepKey);
    setPhotoError(null);
    try {
      await uploadPhotoFile(stepKey, file);
    } catch (err) {
      setPhotoError(err instanceof Error ? err.message : 'Could not upload the photo.');
    } finally {
      setPendingStep(null);
    }
  };

  const cameraBusy = pendingStep != null;
  const activeStep = steps[activePhotoStep] ?? steps[0];
  const activePhotoUri = activeStep ? getPhotoUri(activeStep.key) : undefined;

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
              Request delete location
            </button>
          ) : null}
          {statusNotice ? <div className="info-notice">{statusNotice}</div> : null}
        </div>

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
          Use Previous/Next or click Photo on any step. Reorder steps below.
        </div>

        {photoError || stepsError ? (
          <div className="error-banner">{photoError ?? stepsError}</div>
        ) : null}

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
              <img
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
              {pendingStep === activeStep?.key ? 'Uploading…' : 'Upload / Take picture'}
            </button>
          )}

          <div className="photo-caption">
            <div className="photo-caption-step">Step {activePhotoStep + 1}</div>
            <div className="photo-caption-text">
              {activeStep ? getTitle(activeStep.key, activeStep.title) : ''}
            </div>
          </div>

          <div className="photo-actions">
            <button
              type="button"
              onClick={() => activeStep && triggerPhotoUpload(activeStep.key)}
              disabled={cameraBusy || !ready || !activeStep}
              className="photo-action-btn"
            >
              {pendingStep === activeStep?.key
                ? 'Uploading…'
                : activePhotoUri
                  ? 'Retake / Replace picture'
                  : 'Take / Upload picture'}
            </button>
            {activePhotoUri && activeStep ? (
              <button
                type="button"
                onClick={() => removePhoto(activeStep.key)}
                disabled={cameraBusy || !ready}
                className="photo-action-btn remove-photo-btn"
              >
                Remove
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
              </div>
              <div className="step-controls">
                <button
                  type="button"
                  onClick={() => {
                    moveStep(step.key, -1);
                    if (isActive) scrollToStep(index - 1);
                  }}
                  disabled={!ready || index === 0}
                  className="step-control-btn"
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
                >
                  ↓
                </button>
                <button
                  type="button"
                  onClick={() => scrollToStep(index)}
                  className="step-control-btn"
                >
                  Photo
                </button>
                {step.custom ? (
                  <button
                    type="button"
                    onClick={() => removeStep(step.key)}
                    className="step-control-btn remove-step-btn"
                  >
                    Remove
                  </button>
                ) : null}
              </div>
            </div>
          );
        })}

        <button
          type="button"
          onClick={handleAddStep}
          disabled={!ready}
          className="add-step-btn"
        >
          + Add step
        </button>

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
              disabled={activePhotoStep <= 0}
              onClick={() => scrollToStep(activePhotoStep - 1)}
            >
              ‹
            </button>
            {activePhotoUri ? (
              <img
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
