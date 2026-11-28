import React, { useEffect, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { approveRequest, listDrivers, listRequests, rejectRequest, type LocationRequest } from '../api/requests';

export function AdminScreen({ onClose }: { onClose: () => void }) {
  const [requests, setRequests] = useState<LocationRequest[]>([]);
  const [drivers, setDrivers] = useState<Array<{ id: string; name: string; createdAt: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const [r, d] = await Promise.all([listRequests(), listDrivers()]);
      setRequests(r);
      setDrivers(d);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  const act = async (fn: () => Promise<void>) => { try { await fn(); await load(); } catch (e) { setError(e instanceof Error ? e.message : 'Failed'); } };

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <Text style={styles.title}>Admin Management</Text>
        <Pressable onPress={onClose} style={styles.close}><Text style={styles.closeText}>Close</Text></Pressable>
      </View>
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {loading ? <ActivityIndicator /> : (
        <FlatList
          data={[{ kind: 'section', id: 'r' } as any, ...requests.map(r => ({ kind: 'req', ...r })), { kind: 'section', id: 'd' } as any, ...drivers.map(d => ({ kind: 'driver', ...d }))]}
          keyExtractor={(item: any) => `${item.kind}-${item.id}`}
          renderItem={({ item }: any) => {
            if (item.kind === 'section') return <Text style={styles.section}>{item.id === 'r' ? 'Location Requests' : 'Drivers'}</Text>;
            if (item.kind === 'driver') return <View style={styles.card}><Text style={styles.name}>{item.name}</Text><Text style={styles.meta}>{new Date(item.createdAt).toLocaleString()}</Text></View>;
            return (
              <View style={styles.card}>
                <Text style={styles.name}>{item.type.toUpperCase()} - {item.status}</Text>
                <Text style={styles.meta}>By {item.requestedBy}</Text>
                <Text style={styles.meta}>{item.name ?? item.pinId ?? ''}</Text>
                {item.address ? <Text style={styles.meta}>{item.address}</Text> : null}
                {item.status === 'pending' ? (
                  <View style={styles.row}>
                    <Pressable style={[styles.btn, styles.approve]} onPress={() => act(() => approveRequest(item.id))}><Text style={styles.btnText}>Approve</Text></Pressable>
                    <Pressable style={[styles.btn, styles.reject]} onPress={() => act(() => rejectRequest(item.id))}><Text style={styles.btnText}>Reject</Text></Pressable>
                  </View>
                ) : null}
              </View>
            );
          }}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#f3f4f6', paddingTop: 50, paddingHorizontal: 12 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 },
  title: { fontSize: 22, fontWeight: '800', color: '#111827' },
  close: { backgroundColor: '#e5e7eb', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8 },
  closeText: { fontWeight: '600', color: '#111827' },
  section: { fontSize: 14, fontWeight: '800', color: '#155724', marginTop: 12, marginBottom: 6, textTransform: 'uppercase' },
  card: { backgroundColor: '#fff', borderRadius: 10, padding: 12, marginBottom: 8 },
  name: { fontSize: 15, fontWeight: '700', color: '#111827' },
  meta: { fontSize: 13, color: '#4b5563', marginTop: 2 },
  row: { flexDirection: 'row', gap: 8, marginTop: 10 },
  btn: { flex: 1, paddingVertical: 10, borderRadius: 8, alignItems: 'center' },
  approve: { backgroundColor: '#155724' },
  reject: { backgroundColor: '#b00020' },
  btnText: { color: '#fff', fontWeight: '700' },
  error: { backgroundColor: '#fdecea', color: '#b00020', padding: 10, borderRadius: 8, marginBottom: 8 },
});
