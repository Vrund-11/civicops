import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import { LocateFixed, MapPinOff } from 'lucide-react';
import { statusColorHex } from './badges';
import { Button } from './ui';
import type { ReportStatus } from '@civicops/contracts';
import { formatStatus } from '../lib/format';

export interface MapMarkerItem {
  id: string;
  reportNumber: string;
  title: string;
  status: ReportStatus;
  priority: string;
  locationText: string;
  latitude: number;
  longitude: number;
}

function createPinIcon(color: string, active = false): L.DivIcon {
  const size = active ? 34 : 26;
  const stroke = active ? '#0F172A' : '#FFFFFF';
  return L.divIcon({
    className: 'civic-map-pin',
    iconSize: [size, size],
    iconAnchor: [size / 2, size],
    popupAnchor: [0, -size + 2],
    html: `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <path d="M12 22C12 22 19 15.6863 19 10C19 6.13401 15.866 3 12 3C8.13401 3 5 6.13401 5 10C5 15.6863 12 22 12 22Z" fill="${color}" stroke="${stroke}" stroke-width="2"/>
      <circle cx="12" cy="10" r="2.75" fill="#FFFFFF"/>
    </svg>`,
  });
}

interface LeafletMapProps {
  center?: [number, number];
  zoom?: number;
  heightClass?: string;
  mode: 'picker' | 'markers' | 'readonly';
  value?: { lat: number; lng: number } | null;
  onChange?: (coords: { lat: number; lng: number }) => void;
  markers?: MapMarkerItem[];
  selectedMarkerId?: string | null;
  onSelectMarker?: (marker: MapMarkerItem) => void;
  ariaLabel?: string;
}

const DEFAULT_CENTER: [number, number] = [12.9716, 77.5946];

export function LeafletMap({
  center = DEFAULT_CENTER,
  zoom = 13,
  heightClass = 'h-[320px]',
  mode,
  value = null,
  onChange,
  markers = [],
  selectedMarkerId = null,
  onSelectMarker,
  ariaLabel = 'Interactive issue map',
}: LeafletMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const singleMarkerRef = useRef<L.Marker | null>(null);
  const layerGroupRef = useRef<L.LayerGroup | null>(null);
  const onChangeRef = useRef(onChange);
  const onSelectMarkerRef = useRef(onSelectMarker);
  const [tileErrors, setTileErrors] = useState(0);
  const [geoStatus, setGeoStatus] = useState<string | null>(null);

  onChangeRef.current = onChange;
  onSelectMarkerRef.current = onSelectMarker;

  useEffect(() => {
    const el = containerRef.current;
    if (!el || mapRef.current) return;

    const initialCenter: [number, number] = value ? [value.lat, value.lng] : center;
    const map = L.map(el, {
      center: initialCenter,
      zoom,
      scrollWheelZoom: mode !== 'readonly',
    });

    const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap contributors',
    });

    let errCount = 0;
    tiles.on('tileerror', () => {
      errCount += 1;
      if (errCount >= 3) {
        setTileErrors(errCount);
      }
    });
    tiles.addTo(map);

    layerGroupRef.current = L.layerGroup().addTo(map);

    if (mode === 'picker') {
      map.on('click', (evt: L.LeafletMouseEvent) => {
        const lat = Number(evt.latlng.lat.toFixed(6));
        const lng = Number(evt.latlng.lng.toFixed(6));
        onChangeRef.current?.({ lat, lng });
      });
    }

    mapRef.current = map;

    const resizeTimer = window.setTimeout(() => map.invalidateSize(), 120);
    return () => {
      window.clearTimeout(resizeTimer);
      map.remove();
      mapRef.current = null;
      singleMarkerRef.current = null;
      layerGroupRef.current = null;
    };
    // Initialize map once per mount
  }, [mode]);

  // Sync single picker/readonly pin
  useEffect(() => {
    const map = mapRef.current;
    if (!map || mode === 'markers') return;

    if (!value) {
      if (singleMarkerRef.current) {
        singleMarkerRef.current.remove();
        singleMarkerRef.current = null;
      }
      return;
    }

    const pos: L.LatLngExpression = [value.lat, value.lng];
    if (!singleMarkerRef.current) {
      const m = L.marker(pos, {
        icon: createPinIcon('#0369A1', true),
        draggable: mode === 'picker',
      }).addTo(map);
      if (mode === 'picker') {
        m.on('dragend', () => {
          const ll = m.getLatLng();
          onChangeRef.current?.({
            lat: Number(ll.lat.toFixed(6)),
            lng: Number(ll.lng.toFixed(6)),
          });
        });
      }
      singleMarkerRef.current = m;
    } else {
      singleMarkerRef.current.setLatLng(pos);
    }

    map.panTo(pos, { animate: false });
  }, [mode, value]);

  // Sync multi-marker mode
  useEffect(() => {
    const map = mapRef.current;
    const group = layerGroupRef.current;
    if (!map || !group || mode !== 'markers') return;

    group.clearLayers();
    const bounds: L.LatLngTuple[] = [];

    for (const item of markers) {
      const isSelected = item.id === selectedMarkerId;
      const m = L.marker([item.latitude, item.longitude], {
        icon: createPinIcon(statusColorHex(item.status), isSelected),
        title: `${item.reportNumber} — ${item.title}`,
      });

      const popupContainer = document.createElement('div');
      popupContainer.className = 'min-w-[180px] space-y-1';
      const numEl = document.createElement('div');
      numEl.className = 'text-xs font-bold text-[#0369A1] tabular-nums';
      numEl.textContent = `${item.reportNumber} · ${formatStatus(item.status)}`;
      const titleEl = document.createElement('div');
      titleEl.className = 'text-sm font-bold text-[#0F172A]';
      titleEl.textContent = item.title;
      const locEl = document.createElement('div');
      locEl.className = 'text-xs text-slate-600';
      locEl.textContent = item.locationText;
      popupContainer.append(numEl, titleEl, locEl);

      m.bindPopup(popupContainer);
      m.on('click', () => onSelectMarkerRef.current?.(item));
      m.addTo(group);
      bounds.push([item.latitude, item.longitude]);
    }

    if (bounds.length > 0 && !selectedMarkerId) {
      map.fitBounds(bounds, { padding: [36, 36], maxZoom: 15 });
    }
  }, [mode, markers, selectedMarkerId]);

  const handleLocate = () => {
    if (!navigator.geolocation) {
      setGeoStatus('Geolocation is not supported by this browser.');
      return;
    }
    setGeoStatus('Requesting location…');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = Number(pos.coords.latitude.toFixed(6));
        const lng = Number(pos.coords.longitude.toFixed(6));
        setGeoStatus(null);
        onChangeRef.current?.({ lat, lng });
        mapRef.current?.setView([lat, lng], 16);
      },
      () => {
        setGeoStatus('Location access denied or unavailable. Enter coordinates or address manually.');
      },
      { enableHighAccuracy: true, timeout: 8000 },
    );
  };

  return (
    <div className="space-y-2">
      <div
        className={`relative overflow-hidden rounded-xl border border-slate-300 bg-slate-100 ${heightClass}`}
      >
        <div
          ref={containerRef}
          role="region"
          aria-label={ariaLabel}
          className="h-full w-full"
        />

        {tileErrors >= 3 && (
          <div className="pointer-events-none absolute top-3 right-3 left-3 z-20 flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50/95 px-3 py-2 text-xs font-medium text-amber-950 shadow-sm">
            <MapPinOff className="h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
            Map tiles could not load offline. Coordinates and street address remain fully usable.
          </div>
        )}

        {mode === 'picker' && (
          <div className="absolute top-3 right-3 z-20">
            <Button
              variant="outline"
              size="sm"
              onClick={handleLocate}
              className="border-slate-300 bg-white/95 shadow-sm"
            >
              <LocateFixed className="h-3.5 w-3.5" aria-hidden="true" />
              Use my location
            </Button>
          </div>
        )}
      </div>

      {geoStatus && (
        <p className="text-xs font-medium text-slate-600" role="status">
          {geoStatus}
        </p>
      )}
    </div>
  );
}
