import { CircleMarker, MapContainer, Polyline, TileLayer, Tooltip, useMap, useMapEvents } from 'react-leaflet';
import { useEffect } from 'react';
import 'leaflet/dist/leaflet.css';

// Tile URL is configurable so a self-hosted / commercial OSM tile server can replace the public one.
const TILE_URL = import.meta.env.VITE_TILE_URL || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

function ClickHandler({ onClick }) {
  useMapEvents({ click: (e) => onClick({ lat: e.latlng.lat, lng: e.latlng.lng }) });
  return null;
}

function FitBounds({ points }) {
  const map = useMap();
  useEffect(() => {
    const valid = points.filter(Boolean);
    if (valid.length === 1) map.setView([valid[0].lat, valid[0].lng], Math.max(map.getZoom(), 15));
    if (valid.length > 1) map.fitBounds(valid.map((p) => [p.lat, p.lng]), { padding: [40, 40] });
  }, [map, points]);
  return null;
}

// Circle markers avoid Leaflet's default icon images (which break under bundlers).
export default function RideMap({ center, pickup, drop, route = [], onMapClick, extraMarkers = [], className = '' }) {
  return (
    <MapContainer center={[center.lat, center.lng]} zoom={13} className={`h-full w-full ${className}`} scrollWheelZoom>
      {/* OSM tile policy requires a Referer; the page is no-referrer, so tiles opt in to sending the origin only. */}
      <TileLayer url={TILE_URL} attribution={ATTRIBUTION} maxZoom={19} referrerPolicy="strict-origin-when-cross-origin" />
      {onMapClick && <ClickHandler onClick={onMapClick} />}
      <FitBounds points={[pickup, drop]} />
      {route.length > 1 && <Polyline positions={route} pathOptions={{ color: '#059669', weight: 5, opacity: 0.85 }} />}
      {pickup && (
        <CircleMarker center={[pickup.lat, pickup.lng]} radius={9} pathOptions={{ color: '#fff', weight: 3, fillColor: '#10b981', fillOpacity: 1 }}>
          <Tooltip>Pickup</Tooltip>
        </CircleMarker>
      )}
      {drop && (
        <CircleMarker center={[drop.lat, drop.lng]} radius={9} pathOptions={{ color: '#fff', weight: 3, fillColor: '#dc2626', fillOpacity: 1 }}>
          <Tooltip>Drop</Tooltip>
        </CircleMarker>
      )}
      {extraMarkers.map((m) => (
        <CircleMarker key={m.id} center={[m.lat, m.lng]} radius={7} pathOptions={{ color: '#fff', weight: 2, fillColor: m.color || '#0f172a', fillOpacity: 1 }}>
          {m.label && <Tooltip>{m.label}</Tooltip>}
        </CircleMarker>
      ))}
    </MapContainer>
  );
}
