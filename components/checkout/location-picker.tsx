"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2Icon, MapPinIcon, MapPinnedIcon, TriangleAlertIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { useGoogleMapsLoader } from "@/lib/hooks/use-google-maps-loader";
import type { ShippingLocation } from "@/lib/validators";

// Cairo — only used to center the map before the customer has picked (or
// previously saved) a location. Never submitted on its own.
const DEFAULT_CENTER = { lat: 30.0444, lng: 31.2357 };

type LocationPickerProps = {
  initialLocation?: ShippingLocation;
};

/**
 * Optional "refine delivery location on map" control for checkout.
 *
 * Renders three hidden inputs (`latitude`, `longitude`, `formattedAddress`,
 * `placeId`) that submit alongside the rest of the checkout form whenever a
 * location is confirmed, and nothing when it isn't. The written address
 * fields above this component are always sufficient on their own — a
 * missing API key, a network failure, or the customer simply never opening
 * the map all leave checkout fully usable.
 */
export function LocationPicker({ initialLocation }: LocationPickerProps) {
  const [open, setOpen] = useState(false);
  const [confirmed, setConfirmed] = useState<ShippingLocation | undefined>(initialLocation);
  const [draft, setDraft] = useState<ShippingLocation | undefined>(initialLocation);

  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const markerRef = useRef<GoogleMarkerInstance | null>(null);

  const status = useGoogleMapsLoader(open);

  // Every time the sheet opens, start editing from whatever is currently
  // confirmed so a cancelled edit never leaks into the saved location.
  // Adjusted directly during render (React's recommended pattern for
  // resetting state on a prop/value change) rather than in an effect.
  const [lastOpen, setLastOpen] = useState(open);
  if (open !== lastOpen) {
    setLastOpen(open);
    if (open) setDraft(confirmed);
  }

  useEffect(() => {
    if (status !== "ready" || !open || !mapContainerRef.current) return;
    const maps = window.google?.maps;
    if (!maps) return;

    const start = draft ?? confirmed;
    const center = start ? { lat: start.latitude, lng: start.longitude } : DEFAULT_CENTER;

    const map = new maps.Map(mapContainerRef.current, {
      center,
      zoom: 15,
      streetViewControl: false,
      mapTypeControl: false,
      fullscreenControl: false,
    });

    const marker = new maps.Marker({
      map,
      position: center,
      draggable: true,
    });
    markerRef.current = marker;

    marker.addListener("dragend", () => {
      const position = marker.getPosition();
      if (!position) return;
      const next: ShippingLocation = { latitude: position.lat(), longitude: position.lng() };
      setDraft(next);

      // Reverse geocoding is a nice-to-have for a human-readable summary.
      // If it fails or the SDK doesn't support it, the coordinates alone
      // are still a complete, valid location.
      new maps.Geocoder()
        .geocode({ location: { lat: next.latitude, lng: next.longitude } })
        .then((response) => {
          const result = response.results[0];
          if (!result) return;
          setDraft((prev) =>
            prev && prev.latitude === next.latitude && prev.longitude === next.longitude
              ? { ...prev, formattedAddress: result.formatted_address, placeId: result.place_id }
              : prev,
          );
        })
        .catch(() => undefined);
    });

    return () => { markerRef.current = null; };
  }, [status, open, draft, confirmed]);

  function handleConfirm() {
    setConfirmed(draft);
    setOpen(false);
  }

  function handleRemove() {
    setConfirmed(undefined);
    setDraft(undefined);
  }

  return (
    <div>
      <input type="hidden" name="latitude" value={confirmed?.latitude ?? ""} />
      <input type="hidden" name="longitude" value={confirmed?.longitude ?? ""} />
      <input type="hidden" name="formattedAddress" value={confirmed?.formattedAddress ?? ""} />
      <input type="hidden" name="placeId" value={confirmed?.placeId ?? ""} />

      <Sheet open={open} onOpenChange={setOpen}>
        {confirmed ? (
          <div className="flex items-start gap-3 rounded-lg border bg-background p-4">
            <MapPinnedIcon className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium">Map location selected</p>
              <p className="mt-0.5 truncate text-sm text-muted-foreground">
                {confirmed.formattedAddress ?? `${confirmed.latitude.toFixed(5)}, ${confirmed.longitude.toFixed(5)}`}
              </p>
            </div>
            <div className="flex shrink-0 gap-2">
              <SheetTrigger render={<Button type="button" variant="outline" size="sm" />}>
                Change
              </SheetTrigger>
              <Button type="button" variant="ghost" size="sm" onClick={handleRemove}>
                Remove
              </Button>
            </div>
          </div>
        ) : (
          <SheetTrigger render={<Button type="button" variant="outline" />}>
            <MapPinIcon />
            Refine delivery location on map
          </SheetTrigger>
        )}

        <SheetContent side="bottom" className="h-[85vh] sm:h-[75vh] sm:max-w-none">
          <SheetHeader>
            <SheetTitle>Refine delivery location</SheetTitle>
            <SheetDescription>
              Drag the pin to the exact drop-off point. This is optional — the address you entered
              is always used for delivery either way.
            </SheetDescription>
          </SheetHeader>

          <div className="relative mx-4 flex-1 overflow-hidden rounded-lg border bg-muted">
            {status === "error" ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
                <TriangleAlertIcon className="size-6 text-muted-foreground" aria-hidden="true" />
                <p className="text-sm font-medium">Map unavailable</p>
                <p className="text-sm text-muted-foreground">
                  Your written address will still be used for delivery.
                </p>
              </div>
            ) : (
              <>
                <div ref={mapContainerRef} className="size-full" />
                {status !== "ready" ? (
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-muted">
                    <Loader2Icon className="size-6 animate-spin text-muted-foreground" aria-hidden="true" />
                    <p className="text-sm text-muted-foreground">Loading map…</p>
                  </div>
                ) : null}
              </>
            )}
          </div>

          {status === "ready" && draft ? (
            <p className="px-4 text-sm text-muted-foreground">
              Pinned: {draft.formattedAddress ?? `${draft.latitude.toFixed(5)}, ${draft.longitude.toFixed(5)}`}
            </p>
          ) : null}

          <SheetFooter className="flex-row justify-end gap-2">
            <SheetClose render={<Button type="button" variant="outline" />}>Cancel</SheetClose>
            <Button type="button" onClick={handleConfirm} disabled={status === "error"}>
              Use this location
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>
    </div>
  );
}
