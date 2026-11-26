import React, { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useLocation } from '../hooks/useLocation';
import { usePinStepDetails } from '../hooks/usePinStepDetails';
import { bearingDegrees, cardinalDirection, distanceMeters, formatDistance } from '../utils/geo';
import type { Pin } from '../api/pins';

type PinDetailScreenProps = {
  pin: Pin;
  onClose: () => void;
};

type Step = {
  key: string;
  title: string;
  custom?: boolean;
};

const ARRIVAL_RADIUS_METERS = 20;

export const PinDetailScreen = ({ pin, onClose }: PinDetailScreenProps) => {
  const { location, errorMsg } = useLocation();
  const {
    ready,
    customSteps,
    getTitle,
    getPhotoUri,
    setTitle,
    resetTitle,
    addStep,
    removeStep,
    capturePhoto,
    removePhoto,
  } = usePinStepDetails(pin.id);
  const [pendingStep, setPendingStep] = useState<string | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [newStepKey, setNewStepKey] = useState<string | null>(null);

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

  const steps = useMemo<Step[]>(
    () => [
      ...generatedSteps,
      ...customSteps.map((key) => ({ key, title: 'New step', custom: true })),
    ],
    [customSteps, generatedSteps]
  );

  const handleAddStep = () => {
    const key = addStep();
    setNewStepKey(key);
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

  const cameraBusy = pendingStep != null;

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

        <Text style={styles.stepsHeading}>Steps to get there</Text>
        <Text style={styles.stepsHint}>
          Tap a step title to rename it. Attach a picture to remember each step.
        </Text>
        {photoError ? <Text style={styles.errorBanner}>{photoError}</Text> : null}

        {steps.map((step, index) => {
          const photoUri = getPhotoUri(step.key);
          const isPending = pendingStep === step.key;

          return (
            <View key={step.key} style={styles.card}>
              <View style={styles.stepHeader}>
                <View style={styles.stepNumber}>
                  <Text style={styles.stepNumberText}>{index + 1}</Text>
                </View>
                <TextInput
                  style={styles.stepTitleInput}
                  value={getTitle(step.key, step.title)}
                  onChangeText={(text) => setTitle(step.key, text)}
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
                {step.custom ? (
                  <Pressable
                    onPress={() => removeStep(step.key)}
                    accessibilityRole="button"
                    accessibilityLabel={`Remove step ${index + 1}`}
                    hitSlop={8}
                    style={styles.removeStepButton}
                  >
                    <Text style={styles.removeStepText}>✕</Text>
                  </Pressable>
                ) : null}
              </View>

              {photoUri ? (
                <View style={styles.photoBlock}>
                  <Image
                    key={photoUri}
                    source={{ uri: photoUri }}
                    style={styles.stepPhoto}
                    resizeMode="cover"
                  />
                  <View style={styles.photoActions}>
                    <Pressable
                      onPress={() => handleTakePhoto(step.key)}
                      disabled={cameraBusy || !ready}
                      style={[
                        styles.photoActionButton,
                        (cameraBusy || !ready) && styles.buttonDisabled,
                      ]}
                    >
                      {isPending ? (
                        <ActivityIndicator size="small" color="#155724" />
                      ) : (
                        <Text style={styles.photoActionText}>Retake picture</Text>
                      )}
                    </Pressable>
                    <Pressable
                      onPress={() => removePhoto(step.key)}
                      disabled={cameraBusy || !ready}
                      style={[
                        styles.photoActionButton,
                        styles.removePhotoButton,
                        (cameraBusy || !ready) && styles.buttonDisabled,
                      ]}
                    >
                      <Text style={[styles.photoActionText, styles.removePhotoText]}>Remove</Text>
                    </Pressable>
                  </View>
                </View>
              ) : (
                <Pressable
                  onPress={() => handleTakePhoto(step.key)}
                  disabled={cameraBusy || !ready}
                  style={[styles.photoButton, (cameraBusy || !ready) && styles.buttonDisabled]}
                >
                  {isPending ? (
                    <>
                      <ActivityIndicator size="small" color="#155724" />
                      <Text style={styles.photoButtonText}>Opening camera…</Text>
                    </>
                  ) : (
                    <Text style={styles.photoButtonText}>Take picture</Text>
                  )}
                </Pressable>
              )}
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
  stepsHeading: { fontSize: 18, fontWeight: '700', color: '#155724', marginTop: 4 },
  stepsHint: { fontSize: 13, color: '#666', marginBottom: 2 },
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
  removeStepButton: {
    marginLeft: 8,
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#fdecea',
  },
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
  photoBlock: { marginTop: 12 },
  stepPhoto: { width: '100%', height: 200, borderRadius: 10, backgroundColor: '#e0e0e0' },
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
  photoButton: {
    marginTop: 12,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: '#155724',
    borderRadius: 10,
    paddingVertical: 14,
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 8,
  },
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
});
