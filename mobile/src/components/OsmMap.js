import { useEffect, useRef } from 'react';
import { Linking, StyleSheet, Text, View } from 'react-native';
import MapView, { Marker, Polyline, UrlTile } from 'react-native-maps';
import { config } from '../lib/config';
import { colors } from './ui';

// OpenStreetMap raster tiles over a blank base map (mapType="none"), so no Google/Apple map data is used.
export default function OsmMap({ center, pickup, drop, route = [], markers = [], onLongPress, style }) {
  const ref = useRef(null);

  useEffect(() => {
    const pts = [pickup, drop, ...markers].filter(Boolean).map((p) => ({ latitude: p.lat, longitude: p.lng }));
    if (pts.length > 1) ref.current?.fitToCoordinates(pts, { edgePadding: { top: 60, right: 60, bottom: 60, left: 60 }, animated: true });
    else if (pts.length === 1) ref.current?.animateToRegion({ ...pts[0], latitudeDelta: 0.02, longitudeDelta: 0.02 }, 300);
  }, [pickup, drop, markers.length]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <View style={[styles.wrap, style]}>
      <MapView
        ref={ref}
        style={StyleSheet.absoluteFill}
        mapType="none"
        initialRegion={{ latitude: center.lat, longitude: center.lng, latitudeDelta: 0.05, longitudeDelta: 0.05 }}
        onLongPress={onLongPress ? (e) => onLongPress({ lat: e.nativeEvent.coordinate.latitude, lng: e.nativeEvent.coordinate.longitude }) : undefined}
        toolbarEnabled={false}
        rotateEnabled={false}
      >
        <UrlTile urlTemplate={config.TILE_URL} maximumZ={19} flipY={false} shouldReplaceMapContent />
        {route.length > 1 && <Polyline coordinates={route} strokeColor={colors.brand} strokeWidth={5} />}
        {pickup && <Marker coordinate={{ latitude: pickup.lat, longitude: pickup.lng }} title="Pickup" pinColor="green" />}
        {drop && <Marker coordinate={{ latitude: drop.lat, longitude: drop.lng }} title="Drop" pinColor="red" />}
        {markers.map((m) => <Marker key={m.id} coordinate={{ latitude: m.lat, longitude: m.lng }} title={m.label} pinColor={m.color || 'navy'} />)}
      </MapView>
      {/* OSM licence requires visible attribution. */}
      <Text style={styles.attr} onPress={() => Linking.openURL('https://www.openstreetmap.org/copyright')}>© OpenStreetMap contributors</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { height: 300, borderRadius: 16, overflow: 'hidden', backgroundColor: '#e5e7eb' },
  attr: { position: 'absolute', right: 6, bottom: 4, fontSize: 10, backgroundColor: 'rgba(255,255,255,0.8)', paddingHorizontal: 4, color: '#334155' },
});
