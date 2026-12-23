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

function createClusterIcon(count: number): L.DivIcon {
  return L.divIcon({
    className: 'civic-map-cluster',
    iconSize: [34, 34],
    iconAnchor: [17, 17],
    html: `<div style="display:flex;align-items:center;justify-content:center;width:34px;height:34px;border-radius:9999px;background:#0F172A;color:#FFFFFF;border:2px solid #FFFFFF;font-size:12px;font-weight:700;box-shadow:0 2px 6px rgba(15,23,42,0.35);">${count}</div>`,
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
  clusterMarkers?: boolean;
  ariaLabel?: string;
}

const DEFAULT_CENTER: [number, number] = [12.9716, 77.5946];
const DEFAULT_PRIMARY_TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const DEFAULT_PRIMARY_ATTRIBUTION = '© OpenStreetMap contributors';
const FALLBACK_TILE_URL = 'https://tile.openstreetmap.de/{z}/{x}/{y}.png';
const FALLBACK_ATTRIBUTION = '© OpenStreetMap contributors';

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
  clusterMarkers = false,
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
  const [zoomLevel, setZoomLevel] = useState(zoom);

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

    const primaryUrl = import.meta.env.VITE_TILE_URL || DEFAULT_PRIMARY_TILE_URL;
    const primaryAttr = import.meta.env.VITE_TILE_ATTRIBUTION || DEFAULT_PRIMARY_ATTRIBUTION;

    let activeTiles = L.tileLayer(primaryUrl, {
      maxZoom: 19,
      attribution: primaryAttr,
    });
    let switchedToFallback = primaryUrl === FALLBACK_TILE_URL;
    let errCount = 0;

    const attachErrorHandler = (layer: L.TileLayer) => {
      layer.on('tileerror', () => {
        errCount += 1;
        if (errCount < 3) return;
        if (!switchedToFallback) {
          switchedToFallback = true;
          errCount = 0;
          map.removeLayer(activeTiles);
          activeTiles = L.tileLayer(FALLBACK_TILE_URL, {
            maxZoom: 19,
            attribution: FALLBACK_ATTRIBUTION,
          });
          attachErrorHandler(activeTiles);
          activeTiles.addTo(map);
        } else {
          setTileErrors(errCount);
        }
      });
    };

    attachErrorHandler(activeTiles);
    activeTiles.addTo(map);

    map.on('zoomend', () => {
      setZoomLevel(map.getZoom());
    });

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
    const shouldCluster = clusterMarkers && zoomLevel < 15 && markers.length > 1;

    const renderSingleMarker = (item: MapMarkerItem) => {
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
    };

    if (shouldCluster) {
      const cellDeg = 0.08 / 2 ** Math.max(0, zoomLevel - 10);
      const buckets = new Map<string, MapMarkerItem[]>();
      for (const item of markers) {
        const key = `${Math.floor(item.latitude / cellDeg)}:${Math.floor(item.longitude / cellDeg)}`;
        const arr = buckets.get(key) ?? [];
        arr.push(item);
        buckets.set(key, arr);
        bounds.push([item.latitude, item.longitude]);
      }

      for (const bucket of buckets.values()) {
        if (bucket.length === 1 || bucket.some((i) => i.id === selectedMarkerId)) {
          for (const item of bucket) renderSingleMarker(item);
          continue;
        }
        const avgLat = bucket.reduce((acc, i) => acc + i.latitude, 0) / bucket.length;
        const avgLng = bucket.reduce((acc, i) => acc + i.longitude, 0) / bucket.length;
        const cluster = L.marker([avgLat, avgLng], {
          icon: createClusterIcon(bucket.length),
          title: `${bucket.length} reports in area — click to zoom`,
        });
        cluster.on('click', () => {
          map.setView([avgLat, avgLng], Math.min(16, map.getZoom() + 2));
        });
        cluster.addTo(group);
      }
    } else {
      for (const item of markers) {
        renderSingleMarker(item);
        bounds.push([item.latitude, item.longitude]);
      }
    }

    if (bounds.length > 0 && !selectedMarkerId) {
      map.fitBounds(bounds, { padding: [36, 36], maxZoom: 15 });
    }
  }, [mode, markers, selectedMarkerId, clusterMarkers, zoomLevel]);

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
