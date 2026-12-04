'use client';

import { useEffect, useRef, useState } from 'react';
import type LType from 'leaflet';
import { API_URL, Courier, MapConfig, VEHICLE_LABELS, Vendor } from '@/lib/api';

interface SatelliteMapProps {
  vendors?: Vendor[];
  couriers?: Courier[];
  selectedPoint?: { lat: number; lng: number } | null;
  routeGeometry?: [number, number][] | null;
  onMapClick?: (lat: number, lng: number) => void;
  heightClass?: string;
  hintText?: string;
}

export default function SatelliteMap({
  vendors = [],
  couriers = [],
  selectedPoint = null,
  routeGeometry = null,
  onMapClick,
  heightClass = 'h-[480px]',
  hintText,
}: SatelliteMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<LType.Map | null>(null);
  const leafletRef = useRef<typeof LType | null>(null);
  const overlayLayerRef = useRef<LType.LayerGroup | null>(null);
  const tileLayersRef = useRef<{
    satelliteGroup?: LType.LayerGroup;
    streetsLayer?: LType.TileLayer;
  }>({});
  const onMapClickRef = useRef(onMapClick);
  onMapClickRef.current = onMapClick;

  const [layerMode, setLayerMode] = useState<'satellite' | 'streets'>('satellite');
  const [mapReady, setMapReady] = useState(false);

  // Initialize Leaflet map once using self-hosted backend map-config
  useEffect(() => {
    let cancelled = false;

    async function init() {
      if (!containerRef.current || mapRef.current) return;

      const L = await import('leaflet');
      if (cancelled) return;
      leafletRef.current = L;

      let config: MapConfig = {
        city: "Kattaqo'rg'on",
        center: { lat: 39.8989, lng: 66.2561 },
        defaultZoom: 14,
        minZoom: 11,
        maxZoom: 19,
        layers: {
          satellite: `${API_URL}/api/v1/geo/tiles/satellite/{z}/{x}/{y}`,
          labels: `${API_URL}/api/v1/geo/tiles/labels/{z}/{x}/{y}`,
          streets: `${API_URL}/api/v1/geo/tiles/streets/{z}/{x}/{y}`,
        },
      };

      try {
        const res = await fetch(`${API_URL}/api/v1/geo/map-config`);
        if (res.ok) {
          config = (await res.json()) as MapConfig;
        }
      } catch {
        // fallback to default API_URL proxy URLs
      }

      if (cancelled || !containerRef.current) return;

      const map = L.map(containerRef.current, {
        center: [config.center.lat, config.center.lng],
        zoom: config.defaultZoom,
        minZoom: config.minZoom,
        maxZoom: config.maxZoom,
      });

      const satTiles = L.tileLayer(config.layers.satellite, {
        maxZoom: config.maxZoom,
        attribution: 'Guzar Express Map Proxy',
      });
      const labelTiles = L.tileLayer(config.layers.labels, {
        maxZoom: config.maxZoom,
      });
      const satelliteGroup = L.layerGroup([satTiles, labelTiles]).addTo(map);

      const streetsLayer = L.tileLayer(config.layers.streets, {
        maxZoom: config.maxZoom,
        attribution: 'OpenStreetMap via Guzar Proxy',
      });

      const overlay = L.layerGroup().addTo(map);

      map.on('click', (e: LType.LeafletMouseEvent) => {
        if (onMapClickRef.current) {
          onMapClickRef.current(
            Number(e.latlng.lat.toFixed(6)),
            Number(e.latlng.lng.toFixed(6)),
          );
        }
      });

      mapRef.current = map;
      overlayLayerRef.current = overlay;
      tileLayersRef.current = { satelliteGroup, streetsLayer };
      setMapReady(true);
    }

    void init();

    return () => {
      cancelled = true;
      if (mapRef.current) {
        mapRef.current.remove();
        mapRef.current = null;
      }
    };
  }, []);

  // Switch Satellite vs Streets tile layers
  useEffect(() => {
    const map = mapRef.current;
    const { satelliteGroup, streetsLayer } = tileLayersRef.current;
    if (!map || !satelliteGroup || !streetsLayer) return;

    if (layerMode === 'satellite') {
      if (map.hasLayer(streetsLayer)) map.removeLayer(streetsLayer);
      if (!map.hasLayer(satelliteGroup)) satelliteGroup.addTo(map);
    } else {
      if (map.hasLayer(satelliteGroup)) map.removeLayer(satelliteGroup);
      if (!map.hasLayer(streetsLayer)) streetsLayer.addTo(map);
    }
  }, [layerMode, mapReady]);

  // Render Vendors, Couriers, Selected Point, and Route Polyline
  useEffect(() => {
    const L = leafletRef.current;
    const overlay = overlayLayerRef.current;
    const map = mapRef.current;
    if (!L || !overlay || !map || !mapReady) return;

    overlay.clearLayers();

    // 1. Vendor markers
    for (const v of vendors) {
      const icon = L.divIcon({
        className: 'guzar-vendor-marker',
        html: `<div style="display:flex;align-items:center;gap:4px;background:${
          v.isOpen ? '#065f46' : '#475569'
        };color:#fff;padding:4px 8px;border-radius:9999px;font-size:12px;font-weight:600;white-space:nowrap;border:2px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,0.35);">
          <span>🍽️</span><span>${v.name}</span>
        </div>`,
        iconSize: [140, 28],
        iconAnchor: [20, 14],
      });

      L.marker([v.lat, v.lng], { icon })
        .bindPopup(
          `<strong>${v.name}</strong><br/>${v.addressText}<br/><small>${
            v.isOpen ? '🟢 Ochiq' : '🔴 Yopiq'
          } • Komissiya: ${Math.round(v.commissionRate * 100)}%</small>`,
        )
        .addTo(overlay);
    }

    // 2. Live Courier markers
    for (const c of couriers) {
      if (typeof c.lastLat !== 'number' || typeof c.lastLng !== 'number') continue;
      const meta = VEHICLE_LABELS[c.vehicleType] ?? { label: c.vehicleType, emoji: '🚕' };
      const icon = L.divIcon({
        className: 'guzar-courier-marker',
        html: `<div style="display:flex;align-items:center;gap:4px;background:${
          c.isOnline ? '#0284c7' : '#94a3b8'
        };color:#fff;padding:3px 7px;border-radius:9999px;font-size:11px;font-weight:600;white-space:nowrap;border:2px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,0.35);">
          <span>${meta.emoji}</span><span>${c.user.fullName.split(' ')[0]}</span>
        </div>`,
        iconSize: [110, 26],
        iconAnchor: [16, 13],
      });

      L.marker([c.lastLat, c.lastLng], { icon })
        .bindPopup(
          `<strong>${c.user.fullName}</strong><br/>${meta.emoji} ${meta.label} (${
            c.isOnline ? 'Online' : 'Offline'
          })<br/><small>Maks: ${c.maxDistanceKm} km</small>`,
        )
        .addTo(overlay);
    }

    // 3. Selected point marker (for adding vendor or simulator dropoff)
    if (selectedPoint) {
      const pinIcon = L.divIcon({
        className: 'guzar-selected-pin',
        html: `<div style="background:#e11d48;color:#fff;width:28px;height:28px;border-radius:9999px;display:flex;align-items:center;justify-content:center;font-size:15px;border:3px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,0.4);">📍</div>`,
        iconSize: [28, 28],
        iconAnchor: [14, 14],
      });
      L.marker([selectedPoint.lat, selectedPoint.lng], { icon: pinIcon })
        .bindPopup(
          `Tanlangan nuqta: ${selectedPoint.lat.toFixed(5)}, ${selectedPoint.lng.toFixed(5)}`,
        )
        .addTo(overlay);
    }

    // 4. Route polyline
    if (routeGeometry && routeGeometry.length > 1) {
      const poly = L.polyline(routeGeometry, {
        color: '#f59e0b',
        weight: 5,
        opacity: 0.9,
      }).addTo(overlay);
      map.fitBounds(poly.getBounds(), { padding: [40, 40] });
    }
  }, [vendors, couriers, selectedPoint, routeGeometry, mapReady]);

  return (
    <div className="relative rounded-xl overflow-hidden border border-slate-200 shadow-sm bg-slate-900">
      <div ref={containerRef} className={`w-full ${heightClass}`} />

      <div className="absolute top-3 right-3 z-[500] flex items-center gap-1 bg-white/95 backdrop-blur p-1 rounded-lg shadow border border-slate-200">
        <button
          type="button"
          onClick={() => setLayerMode('satellite')}
          className={`px-3 py-1.5 text-xs font-semibold rounded-md transition ${
            layerMode === 'satellite'
              ? 'bg-emerald-600 text-white'
              : 'text-slate-700 hover:bg-slate-100'
          }`}
        >
          🛰️ Sputnik
        </button>
        <button
          type="button"
          onClick={() => setLayerMode('streets')}
          className={`px-3 py-1.5 text-xs font-semibold rounded-md transition ${
            layerMode === 'streets'
              ? 'bg-emerald-600 text-white'
              : 'text-slate-700 hover:bg-slate-100'
          }`}
        >
          🗺️ Ko‘cha
        </button>
      </div>

      {hintText && (
        <div className="absolute bottom-3 left-3 z-[500] bg-slate-900/85 text-white text-xs px-3 py-1.5 rounded-lg backdrop-blur">
          {hintText}
        </div>
      )}
    </div>
  );
}
