/**
 * Hand-written subset of the Google Maps JavaScript API surface used by the
 * checkout map picker (`components/checkout/location-picker.tsx` and
 * `lib/maps/*`). Deliberately narrow instead of pulling in
 * `@types/google.maps`: a map, one draggable marker, and forward/reverse
 * geocoding.
 */

declare global {
  type GoogleLatLngLiteral = { lat: number; lng: number };

  interface GoogleLatLng {
    lat(): number;
    lng(): number;
  }

  /** Handle returned by `addListener`; `remove()` detaches the listener. */
  interface GoogleMapsEventListener {
    remove(): void;
  }

  interface GoogleMapMouseEvent {
    latLng?: GoogleLatLng | null;
  }

  interface GoogleMapInstance {
    setCenter(latLng: GoogleLatLngLiteral): void;
    panTo(latLng: GoogleLatLngLiteral): void;
    getCenter(): GoogleLatLng | undefined;
    setZoom(zoom: number): void;
    getZoom(): number | undefined;
    addListener(eventName: "click", handler: (event: GoogleMapMouseEvent) => void): GoogleMapsEventListener;
  }

  interface GoogleMarkerInstance {
    getPosition(): GoogleLatLng | null;
    setPosition(latLng: GoogleLatLngLiteral): void;
    setVisible(visible: boolean): void;
    setMap(map: GoogleMapInstance | null): void;
    addListener(eventName: "dragend", handler: () => void): GoogleMapsEventListener;
  }

  interface GoogleGeocoderAddressComponent {
    long_name: string;
    short_name: string;
    types: string[];
  }

  interface GoogleGeocoderResult {
    formatted_address: string;
    place_id: string;
    types?: string[];
    address_components?: GoogleGeocoderAddressComponent[];
    partial_match?: boolean;
    geometry?: {
      location: GoogleLatLng;
      location_type?: string;
    };
  }

  interface GoogleGeocoderResponse {
    results: GoogleGeocoderResult[];
  }

  type GoogleGeocoderRequest =
    | { location: GoogleLatLngLiteral }
    | { address: string; region?: string };

  interface GoogleGeocoder {
    geocode(request: GoogleGeocoderRequest): Promise<GoogleGeocoderResponse>;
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
