/**
 * Hand-written subset of the Google Maps JavaScript API surface used by
 * `components/checkout/location-picker.tsx`. Deliberately narrow instead of
 * pulling in `@types/google.maps` — Phase 4 only needs a map, a draggable
 * marker, and reverse geocoding.
 */

declare global {
  type GoogleLatLngLiteral = { lat: number; lng: number };

  interface GoogleLatLng {
    lat(): number;
    lng(): number;
  }

  interface GoogleMapInstance {
    setCenter(latLng: GoogleLatLngLiteral): void;
    setZoom(zoom: number): void;
  }

  interface GoogleMarkerInstance {
    getPosition(): GoogleLatLng | null;
    setPosition(latLng: GoogleLatLngLiteral): void;
    addListener(eventName: "dragend" | "position_changed", handler: () => void): void;
  }

  interface GoogleGeocoderResult {
    formatted_address: string;
    place_id: string;
  }

  interface GoogleGeocoderResponse {
    results: GoogleGeocoderResult[];
  }

  interface GoogleGeocoder {
    geocode(request: { location: GoogleLatLngLiteral }): Promise<GoogleGeocoderResponse>;
  }

  interface GoogleMapsNamespace {
    Map: new (element: HTMLElement, options: Record<string, unknown>) => GoogleMapInstance;
    Marker: new (options: Record<string, unknown>) => GoogleMarkerInstance;
    Geocoder: new () => GoogleGeocoder;
  }

  interface Window {
    google?: { maps: GoogleMapsNamespace };
  }
}

export {};
