import React, { useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Modal,
  NativeScrollEvent,
  NativeSyntheticEvent,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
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
    capturePhoto,
    removePhoto,
  } = usePinStepDetails(pin.id);
  const [pendingStep, setPendingStep] = useState<string | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [newStepKey, setNewStepKey] = useState<string | null>(null);
  const [activePhotoStep, setActivePhotoStep] = useState(0);
  const [photoViewerOpen, setPhotoViewerOpen] = useState(false);
  const photoScrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const viewerScrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const photoWidth = Math.max(280, windowWidth - 56);
  const viewerHeight = Math.max(320, windowHeight - 170);

  const coords = { latitude: pin.latitude, longitude: pin.longitude };
  const userCoords = location
    ? { latitude: location.coords.latitude, longitude: location.coords.longitude }
    : null;

  const distance = userCoords ? distanceMeters(userCoords, coords) : null;
  const bearing = userCoords ? bearingDegrees(userCoords, coords) : null;

  const generatedSteps = useMemo<Step[]>(() => {
    if (!userCoords || distance == null || bearing == null) {
      return [
        {
          key: 'enable-location',
          title: 'Turn on location access',
        },
        {
          key: 'open-maps',
          title: `Search for "${pin.name}" in your maps app`,
        },
        {
          key: 'find-place',
          title: pin.address ? `Go to ${pin.address}` : 'Follow the pin marker',
        },
        {
          key: 'arrive',
          title: 'Arrive next to the pin',
        },
      ];
    }

    const direction = cardinalDirection(bearing);
    const distanceLabel = formatDistance(distance);

    if (distance <= ARRIVAL_RADIUS_METERS) {
      return [
        {
          key: 'arrived',
          title: 'You are here',
        },
        {
          key: 'look-around',
          title: `Look around for "${pin.name}"`,
        },
        {
          key: 'confirm',
          title: pin.address ? `Confirm you are near ${pin.address}` : 'Confirm the exact spot',
        },
      ];
    }

    return [
      {
        key: 'start',
        title: 'Start from your current location',
      },
      {
        key: 'head',
        title: `Head ${direction} for about ${distanceLabel}`,
      },
      {
        key: 'address',
        title: pin.address ? `Continue toward ${pin.address}` : 'Follow the pin marker',
      },
      {
        key: 'notes',
        title: pin.notes?.trim() ? `Keep in mind: ${pin.notes.trim()}` : 'Check the map often',
      },
      {
        key: 'arrive',
        title: `Arrive within ${ARRIVAL_RADIUS_METERS} m of the pin`,
      },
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

  React.useEffect(() => {
    if (ready) syncStepOrder(baseSteps.map((step) => step.key));
  }, [baseSteps, ready, syncStepOrder]);

  React.useEffect(() => {
    setActivePhotoStep((prev) => Math.min(prev, Math.max(0, steps.length - 1)));
  }, [steps.length]);

  const scrollToStep = (index: number, animated = true) => {
    const clamped = Math.max(0, Math.min(index, steps.length - 1));
    photoScrollRef.current?.scrollTo({ x: clamped * photoWidth, animated });
    viewerScrollRef.current?.scrollTo({ x: clamped * windowWidth, animated });
    setActivePhotoStep(clamped);
  };

  const openPhotoViewer = (index: number) => {
    scrollToStep(index, false);
    setPhotoViewerOpen(true);
  };

  const handleAddStep = () => {
    const key = addStep();
    setNewStepKey(key);
    setTimeout(() => scrollToStep(steps.length), 50);
  };

  const handleTakePhoto = async (stepKey: string) => {
    setPhotoError(null);
    setPendingStep(stepKey);
    try {
      await capturePhoto(stepKey);
    } catch (err) {
      setPhotoError(
        err instanceof Error ? err.message : 'Could not open the camera. Please try again.'
      );
    } finally {
      setPendingStep(null);
    }
  };

  const handlePhotoMomentumEnd = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const index = Math.round(event.nativeEvent.contentOffset.x / photoWidth);
    const clamped = Math.max(0, Math.min(index, steps.length - 1));
    setActivePhotoStep(clamped);
    viewerScrollRef.current?.scrollTo({ x: clamped * windowWidth, animated: false });
  };

  const handleViewerMomentumEnd = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const index = Math.round(event.nativeEvent.contentOffset.x / windowWidth);
    const clamped = Math.max(0, Math.min(index, steps.length - 1));
    setActivePhotoStep(clamped);
    photoScrollRef.current?.scrollTo({ x: clamped * photoWidth, animated: false });
  };

  const cameraBusy = pendingStep != null;
  const activeStep = steps[activePhotoStep] ?? steps[0];

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <View style={styles.header}>
        <Pressable
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Back to map"
          style={styles.backButton}
        >
          <Text style={styles.backButtonText}>‹ Map</Text>
        </Pressable>
        <Text style={styles.headerTitle} numberOfLines={1}>
          {pin.name}
        </Text>
        <View style={styles.headerSpacer} />
      </View>

      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.card}>
          <Text style={styles.sectionTitle}>Location details</Text>

          <Text style={styles.label}>Name</Text>
          <Text style={styles.value}>{pin.name}</Text>

          <Text style={styles.label}>Address</Text>
          <Text style={styles.value}>{pin.address?.trim() || 'No address saved'}</Text>

          <Text style={styles.label}>Notes</Text>
          <Text style={styles.value}>{pin.notes?.trim() || 'No notes saved'}</Text>
          {role === 'driver' ? (
            <Pressable
              onPress={async () => {
                try { await createDeleteRequest(pin.id); setPhotoError('Delete request sent to admin.'); }
                catch (e) { setPhotoError(e instanceof Error ? e.message : 'Could not send request'); }
              }}
              style={styles.requestDeleteBtn}
            >
              <Text style={styles.requestDeleteText}>Request delete location</Text>
            </Pressable>
          ) : null}
        </View>

        <View style={[styles.card, styles.summaryCard]}>
          <Text style={styles.sectionTitle}>From your location</Text>
          {distance != null && bearing != null ? (
            <>
              <Text style={styles.summaryDistance}>{formatDistance(distance)}</Text>
              <Text style={styles.summaryText}>
                {cardinalDirection(bearing)} ({Math.round(bearing)}°) from where you are now
              </Text>
            </>
          ) : (
            <Text style={styles.summaryText}>
              {errorMsg ?? 'Waiting for your current location…'}
            </Text>
          )}
        </View>

        <View style={styles.stepsHeaderRow}>
          <Text style={styles.stepsHeading}>Steps to get there</Text>
          <Text style={styles.stepsCount}>{activePhotoStep + 1}/{steps.length}</Text>
        </View>
        <Text style={styles.stepsHint}>
          Swipe photos right for next, left for previous. Reorder steps below.
        </Text>
        {photoError || stepsError ? (
          <Text style={styles.errorBanner}>{photoError ?? stepsError}</Text>
        ) : null}

        <View style={styles.card}>
          <ScrollView
            ref={photoScrollRef}
            horizontal
            pagingEnabled
            showsHorizontalScrollIndicator={false}
            onMomentumScrollEnd={handlePhotoMomentumEnd}
            accessibilityLabel="Step photos. Swipe right for next, left for previous."
            style={styles.swipeCarousel}
          >
            {steps.map((step, index) => {
              const photoUri = getPhotoUri(step.key);
              const isPending = pendingStep === step.key;
              return (
                <View key={step.key} style={[styles.swipePage, { width: photoWidth }]}>
                  {photoUri ? (
                    <Pressable
                      onPress={() => openPhotoViewer(index)}
                      accessibilityRole="button"
                      accessibilityLabel={`Open full screen photo for step ${index + 1}`}
                    >
                      <Image
                        key={photoUri}
                        source={{ uri: photoUri }}
                        style={styles.stepPhoto}
                        resizeMode="cover"
                      />
                    </Pressable>
                  ) : (
                    <Pressable
                      onPress={() => handleTakePhoto(step.key)}
                      disabled={cameraBusy || !ready}
                      accessibilityRole="button"
                      accessibilityLabel={`Take picture for step ${index + 1}`}
                      style={[styles.photoPlaceholder, (cameraBusy || !ready) && styles.buttonDisabled]}
                    >
                      {isPending ? (
                        <ActivityIndicator size="small" color="#155724" />
                      ) : (
                        <Text style={styles.photoButtonText}>Take picture</Text>
                      )}
                    </Pressable>
                  )}
                </View>
              );
            })}
          </ScrollView>

          <View style={styles.photoCaption}>
            <Text style={styles.photoCaptionStep}>Step {activePhotoStep + 1}</Text>
            <Text style={styles.photoCaptionText}>
              {activeStep ? getTitle(activeStep.key, activeStep.title) : ''}
            </Text>
          </View>

          <View style={styles.photoActions}>
            <Pressable
              onPress={() => activeStep && handleTakePhoto(activeStep.key)}
              disabled={cameraBusy || !ready || !activeStep}
              accessibilityRole="button"
              accessibilityLabel={getPhotoUri(activeStep?.key ?? '') ? 'Retake picture for current step' : 'Take picture for current step'}
              style={[styles.photoActionButton, (cameraBusy || !ready || !activeStep) && styles.buttonDisabled]}
            >
              {pendingStep === activeStep?.key ? (
                <ActivityIndicator size="small" color="#155724" />
              ) : (
                <Text style={styles.photoActionText}>
                  {activeStep && getPhotoUri(activeStep.key) ? 'Retake picture' : 'Take picture'}
                </Text>
              )}
            </Pressable>
            {activeStep && getPhotoUri(activeStep.key) ? (
              <Pressable
                onPress={() => removePhoto(activeStep.key)}
                disabled={cameraBusy || !ready}
                accessibilityRole="button"
                accessibilityLabel="Remove picture for current step"
                style={[styles.photoActionButton, styles.removePhotoButton, (cameraBusy || !ready) && styles.buttonDisabled]}
              >
                <Text style={[styles.photoActionText, styles.removePhotoText]}>Remove</Text>
              </Pressable>
            ) : null}
          </View>
        </View>

        {steps.map((step, index) => {
          const isActive = index === activePhotoStep;
          return (
            <View key={step.key} style={[styles.card, isActive && styles.activeStepCard]}>
              <View style={styles.stepHeader}>
                <View style={styles.stepNumber}>
                  <Text style={styles.stepNumberText}>{index + 1}</Text>
                </View>
                <TextInput
                  style={styles.stepTitleInput}
                  value={getTitle(step.key, step.title)}
                  onChangeText={(text) => setTitle(step.key, text)}
                  onFocus={() => scrollToStep(index)}
                  onBlur={() => {
                    if (!getTitle(step.key, step.title).trim()) resetTitle(step.key);
                    if (newStepKey === step.key) setNewStepKey(null);
                  }}
                  editable={ready}
                  autoFocus={step.key === newStepKey}
                  placeholder="Step title"
                  placeholderTextColor="#9aa0a6"
                  selectTextOnFocus
                  accessibilityLabel={`Title for step ${index + 1}`}
                />
              </View>
              <View style={styles.stepControls}>
                <Pressable
                  onPress={() => { moveStep(step.key, -1); if (isActive) scrollToStep(index - 1); }}
                  disabled={!ready || index === 0}
                  accessibilityRole="button"
                  accessibilityLabel={`Move step ${index + 1} up`}
                  style={[styles.stepControlButton, (!ready || index === 0) && styles.buttonDisabled]}
                >
                  <Text style={styles.stepControlText}>↑</Text>
                </Pressable>
                <Pressable
                  onPress={() => { moveStep(step.key, 1); if (isActive) scrollToStep(index + 1); }}
                  disabled={!ready || index === steps.length - 1}
                  accessibilityRole="button"
                  accessibilityLabel={`Move step ${index + 1} down`}
                  style={[styles.stepControlButton, (!ready || index === steps.length - 1) && styles.buttonDisabled]}
                >
                  <Text style={styles.stepControlText}>↓</Text>
                </Pressable>
                <Pressable
                  onPress={() => scrollToStep(index)}
                  accessibilityRole="button"
                  accessibilityLabel={`Show photo for step ${index + 1}`}
                  style={styles.stepControlButton}
                >
                  <Text style={styles.stepControlText}>Photo</Text>
                </Pressable>
                {step.custom ? (
                  <Pressable
                    onPress={() => removeStep(step.key)}
                    accessibilityRole="button"
                    accessibilityLabel={`Remove step ${index + 1}`}
                    style={[styles.stepControlButton, styles.removeStepButton]}
                  >
                    <Text style={styles.removeStepText}>Remove</Text>
                  </Pressable>
                ) : null}
              </View>
            </View>
          );
        })}

        <Pressable
          onPress={handleAddStep}
          disabled={!ready}
          accessibilityRole="button"
          accessibilityLabel="Add step"
          style={[styles.addStepButton, !ready && styles.buttonDisabled]}
        >
          <Text style={styles.addStepButtonText}>+ Add step</Text>
        </Pressable>

        <Text style={styles.disclaimer}>
          Steps are estimated from your current position and compass bearing. They do not include
          live traffic or turn-by-turn road routing.
        </Text>
      </ScrollView>

      <Modal visible={photoViewerOpen} animationType="fade" onRequestClose={() => setPhotoViewerOpen(false)}>
        <View style={styles.viewerContainer}>
          <View style={styles.viewerHeader}>
            <Pressable
              onPress={() => setPhotoViewerOpen(false)}
              accessibilityRole="button"
              accessibilityLabel="Close full screen photo"
              style={styles.viewerCloseButton}
            >
              <Text style={styles.viewerCloseText}>Close</Text>
            </Pressable>
            <Text style={styles.viewerCount}>{activePhotoStep + 1}/{steps.length}</Text>
          </View>

          <ScrollView
            ref={viewerScrollRef}
            horizontal
            pagingEnabled
            showsHorizontalScrollIndicator={false}
            onMomentumScrollEnd={handleViewerMomentumEnd}
            contentOffset={{ x: activePhotoStep * windowWidth, y: 0 }}
            accessibilityLabel="Full screen step photos"
          >
            {steps.map((step, index) => {
              const photoUri = getPhotoUri(step.key);
              return (
                <View key={step.key} style={[styles.viewerSlide, { width: windowWidth }]}>
                  {photoUri ? (
                    <Image
                      key={photoUri}
                      source={{ uri: photoUri }}
                      style={[styles.viewerPhoto, { width: windowWidth, height: viewerHeight }]}
                      resizeMode="contain"
                      accessibilityLabel={`Full screen photo for step ${index + 1}`}
                    />
                  ) : (
                    <View style={[styles.viewerPlaceholder, { width: windowWidth - 32, height: viewerHeight }]}>
                      <Text style={styles.viewerPlaceholderText}>No picture for this step</Text>
                    </View>
                  )}
                </View>
              );
            })}
          </ScrollView>

          <View style={styles.viewerCaption}>
            <Text style={styles.viewerCaptionStep}>Step {activePhotoStep + 1}</Text>
            <Text style={styles.viewerCaptionText}>
              {activeStep ? getTitle(activeStep.key, activeStep.title) : ''}
            </Text>
          </View>
        </View>
      </Modal>
    </KeyboardAvoidingView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#f2f2f2' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingTop: 50,
    paddingBottom: 12,
    paddingHorizontal: 12,
    backgroundColor: '#155724',
  },
  backButton: { paddingVertical: 6, paddingRight: 12 },
  backButtonText: { color: '#fff', fontSize: 16, fontWeight: '600' },
  headerTitle: { flex: 1, color: '#fff', fontSize: 18, fontWeight: '700', textAlign: 'center' },
  headerSpacer: { width: 56 },
  content: { padding: 12, paddingBottom: 32, gap: 12 },
  card: { backgroundColor: '#fff', borderRadius: 12, padding: 16 },
  summaryCard: { backgroundColor: '#e8f5e9' },
  sectionTitle: { fontSize: 16, fontWeight: '700', color: '#155724', marginBottom: 10 },
  label: { fontSize: 12, color: '#777', marginTop: 8, textTransform: 'uppercase' },
  value: { fontSize: 15, color: '#222', marginTop: 2 },
  summaryDistance: { fontSize: 32, fontWeight: '700', color: '#155724' },
  summaryText: { fontSize: 14, color: '#333', marginTop: 4 },
  stepsHeaderRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 4 },
  stepsHeading: { fontSize: 18, fontWeight: '700', color: '#155724' },
  stepsCount: { fontSize: 13, fontWeight: '700', color: '#155724' },
  stepsHint: { fontSize: 13, color: '#666', marginBottom: 2 },
  activeStepCard: { borderWidth: 2, borderColor: '#155724' },
  stepHeader: { flexDirection: 'row', alignItems: 'center' },
  stepNumber: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: '#155724',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 10,
  },
  stepNumberText: { color: '#fff', fontSize: 13, fontWeight: '700' },
  stepTitleInput: {
    flex: 1,
    fontSize: 16,
    fontWeight: '700',
    color: '#155724',
    borderBottomWidth: 1,
    borderBottomColor: '#c8e6c9',
    paddingVertical: 4,
    paddingHorizontal: 2,
  },
  stepControls: { flexDirection: 'row', gap: 8, marginTop: 12, flexWrap: 'wrap' },
  stepControlButton: {
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#155724',
    backgroundColor: '#fff',
  },
  stepControlText: { color: '#155724', fontSize: 13, fontWeight: '600' },
  removeStepButton: { borderColor: '#b00020', backgroundColor: '#fdecea' },
  removeStepText: { color: '#b00020', fontSize: 13, fontWeight: '700' },
  addStepButton: {
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: '#155724',
    borderRadius: 10,
    paddingVertical: 14,
    alignItems: 'center',
    backgroundColor: '#fff',
  },
  addStepButtonText: { color: '#155724', fontSize: 15, fontWeight: '700' },
  swipeCarousel: { width: '100%' },
  swipePage: { paddingRight: 0 },
  stepPhoto: { width: '100%', height: 340, borderRadius: 10, backgroundColor: '#e0e0e0' },
  photoPlaceholder: {
    width: '100%',
    height: 340,
    borderRadius: 10,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: '#155724',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#f7fbf7',
  },
  photoCaption: { marginTop: 12 },
  photoCaptionStep: { fontSize: 12, color: '#777', textTransform: 'uppercase', fontWeight: '700' },
  photoCaptionText: { fontSize: 15, color: '#222', marginTop: 2 },
  photoActions: { flexDirection: 'row', gap: 10, marginTop: 10 },
  photoActionButton: {
    flex: 1,
    borderWidth: 1,
    borderColor: '#155724',
    borderRadius: 8,
    paddingVertical: 10,
    alignItems: 'center',
  },
  photoActionText: { color: '#155724', fontSize: 14, fontWeight: '600' },
  removePhotoButton: { borderColor: '#b00020' },
  removePhotoText: { color: '#b00020' },
  photoButtonText: { color: '#155724', fontSize: 15, fontWeight: '600' },
  buttonDisabled: { opacity: 0.5 },
  errorBanner: {
    backgroundColor: '#fdecea',
    color: '#b00020',
    padding: 10,
    borderRadius: 8,
    fontSize: 13,
  },
  disclaimer: { fontSize: 12, color: '#777', textAlign: 'center', paddingHorizontal: 8 },
  requestDeleteBtn: { marginTop: 12, backgroundColor: '#fdecea', paddingVertical: 10, borderRadius: 8, alignItems: 'center' },
  requestDeleteText: { color: '#b00020', fontWeight: '700' },
  viewerContainer: { flex: 1, backgroundColor: '#000' },
  viewerHeader: {
    paddingTop: 52,
    paddingHorizontal: 16,
    paddingBottom: 12,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  viewerCloseButton: {
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 8,
    backgroundColor: 'rgba(255,255,255,0.16)',
  },
  viewerCloseText: { color: '#fff', fontSize: 15, fontWeight: '600' },
  viewerCount: { color: '#fff', fontSize: 14, fontWeight: '700' },
  viewerSlide: { alignItems: 'center', justifyContent: 'center' },
  viewerPhoto: { backgroundColor: '#000' },
  viewerPlaceholder: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.25)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  viewerPlaceholderText: { color: '#fff', fontSize: 16 },
  viewerCaption: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 28 },
  viewerCaptionStep: { color: '#b7d7b9', fontSize: 12, fontWeight: '700', textTransform: 'uppercase' },
  viewerCaptionText: { color: '#fff', fontSize: 18, fontWeight: '600', marginTop: 4 },
});
