import React, { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

type Props = {
  onAdminLogin: (email: string, password: string) => Promise<void>;
  onDriverContinue: (name: string) => Promise<void>;
};

export function LoginScreen({ onAdminLogin, onDriverContinue }: Props) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [driverName, setDriverName] = useState('');
  const [mode, setMode] = useState<'choose' | 'driver'>('choose');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : 'Failed'); } finally { setBusy(false); }
  };

  return (
    <View style={styles.container}>
      <View style={styles.card}>
        <Text style={styles.logo}>GPS</Text>
        <Text style={styles.title}>Unit Finder</Text>
        {error ? <Text style={styles.error}>{error}</Text> : null}

        {mode === 'choose' ? (
          <>
            <Text style={styles.label}>Email</Text>
            <TextInput style={styles.input} value={email} onChangeText={setEmail} autoCapitalize="none" keyboardType="email-address" placeholder="admin@gpsapp.local" placeholderTextColor="#9aa0a6" />
            <Text style={styles.label}>Password</Text>
            <TextInput style={styles.input} value={password} onChangeText={setPassword} secureTextEntry placeholder="Password" placeholderTextColor="#9aa0a6" />
            <Pressable style={[styles.primary, busy && styles.disabled]} disabled={busy} onPress={() => run(() => onAdminLogin(email.trim(), password))}>
              {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryText}>Sign in as Admin</Text>}
            </Pressable>
            <Pressable style={[styles.secondary, busy && styles.disabled]} disabled={busy} onPress={() => setMode('driver')}>
              <Text style={styles.secondaryText}>Continue as Driver</Text>
            </Pressable>
          </>
        ) : (
          <>
            <Text style={styles.label}>Your name</Text>
            <TextInput style={styles.input} value={driverName} onChangeText={setDriverName} placeholder="Driver name" placeholderTextColor="#9aa0a6" />
            <Pressable style={[styles.primary, busy && styles.disabled]} disabled={busy} onPress={() => run(() => onDriverContinue(driverName.trim()))}>
              {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryText}>Continue</Text>}
            </Pressable>
            <Pressable style={[styles.secondary, busy && styles.disabled]} disabled={busy} onPress={() => setMode('choose')}>
              <Text style={styles.secondaryText}>Back</Text>
            </Pressable>
          </>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0f172a', justifyContent: 'center', padding: 24 },
  card: { backgroundColor: '#fff', borderRadius: 16, padding: 24 },
  logo: { fontSize: 40, fontWeight: '800', color: '#155724', textAlign: 'center' },
  title: { fontSize: 20, fontWeight: '700', color: '#111827', textAlign: 'center', marginBottom: 20 },
  label: { fontSize: 12, fontWeight: '700', color: '#6b7280', textTransform: 'uppercase', marginBottom: 6, marginTop: 10 },
  input: { borderWidth: 1, borderColor: '#d1d5db', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15, color: '#111', backgroundColor: '#fff' },
  primary: { marginTop: 18, backgroundColor: '#155724', paddingVertical: 14, borderRadius: 10, alignItems: 'center' },
  primaryText: { color: '#fff', fontSize: 16, fontWeight: '700' },
  secondary: { marginTop: 10, backgroundColor: '#e5e7eb', paddingVertical: 14, borderRadius: 10, alignItems: 'center' },
  secondaryText: { color: '#111827', fontSize: 15, fontWeight: '600' },
  disabled: { opacity: 0.6 },
  error: { backgroundColor: '#fdecea', color: '#b00020', padding: 10, borderRadius: 8, marginBottom: 8 },
});
