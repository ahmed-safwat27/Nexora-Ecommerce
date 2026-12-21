"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  ArrowDownIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  Loader2Icon,
  LocateFixedIcon,
  MapPinIcon,
  MapPinnedIcon,
  SearchIcon,
  TriangleAlertIcon,
} from "lucide-react";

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
import { nudgePosition, type NudgeDirection } from "@/lib/maps/coordinates";
import { isRetryableFailure, type GoogleMapsFailureReason } from "@/lib/maps/google-maps-loader";
import { createPickerSession } from "@/lib/maps/location-picker-session";
import { createMapPickerController, DEFAULT_MAP_ZOOM, type MapPickerController } from "@/lib/maps/map-picker-controller";
import { isPinStale, normalizeAddressText, type AddressText } from "@/lib/maps/pin-address";
import type { ShippingLocation } from "@/lib/validators";
import { useT } from "@/components/shared/locale-provider";
import { formatMessage } from "@/lib/i18n";

// Cairo — only used to center the map before the customer has picked (or
// previously saved) a location. Never submitted on its own.
const DEFAULT_CENTER = { lat: 30.0444, lng: 31.2357 };

type LocationPickerProps = {
  initialLocation?: ShippingLocation;
  /** The street and city currently typed in the checkout form. */
  addressText: AddressText;
  /**
   * Writes text into the street-address field. Called ONLY after the customer
   * explicitly chose "Use this as my address" (or "Undo"); never automatically.
   */
  onApplyAddress: (text: string) => void;
};

type Confirmed = { location: ShippingLocation; snapshot: string };

const NUDGES: { direction: NudgeDirection; Icon: typeof ArrowUpIcon; labelKey: "mapNudgeNorth" | "mapNudgeSouth" | "mapNudgeEast" | "mapNudgeWest" }[] = [
  { direction: "north", Icon: ArrowUpIcon, labelKey: "mapNudgeNorth" },
  { direction: "south", Icon: ArrowDownIcon, labelKey: "mapNudgeSouth" },
  { direction: "west", Icon: ArrowLeftIcon, labelKey: "mapNudgeWest" },
  { direction: "east", Icon: ArrowRightIcon, labelKey: "mapNudgeEast" },
];

/**
 * Optional "refine delivery location on map" control for checkout.
 *
 * Renders hidden inputs (`latitude`, `longitude`, `formattedAddress`,
 * `placeId`) that submit alongside the checkout form whenever a confirmed pin
 * is still valid for the written address, and nothing otherwise. The written
 * address is always sufficient on its own: a missing key, a network failure, a
 * Google authentication failure, an SDK error, a geocoding failure, or never
 * opening the map all leave checkout fully usable, and none of them removes or
 * rewrites what the customer typed.
 *
 * Lifecycle: the Google `Map` and `Marker` are created ONCE per sheet visit by
 * `createMapPickerController` (effect depends only on sheet-open + SDK-ready +
 * retry counter, never on the pin position). Pin moves, geocoding and
 * suggestions live in `createPickerSession`, outside React's render cycle.
 *
 * Pin and text stay consistent: a confirmed pin is tied to the address text it
 * was confirmed against; if street or city change afterwards the pin is
 * withheld from the order until the customer keeps it again.
 */
export function LocationPicker({ initialLocation, addressText, onApplyAddress }: LocationPickerProps) {
  const { t, locale } = useT();
  const [open, setOpen] = useState(false);
  const [confirmed, setConfirmed] = useState<Confirmed | undefined>(() =>
    initialLocation ? { location: initialLocation, snapshot: normalizeAddressText(addressText) } : undefined,
  );
  // Text the street field held before the last "Use this as my address".
  const [undoText, setUndoText] = useState<string | undefined>(undefined);

  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<MapPickerController | null>(null);

  const [session] = useState(() =>
    createPickerSession({
      getGeocoder: () => (window.google?.maps ? new window.google.maps.Geocoder() : undefined),
    }),
  );
  const picker = useSyncExternalStore(session.subscribe, session.getState, session.getState);

  const { status, reason: loaderReason, retry: retryLoader } = useGoogleMapsLoader(open, locale);
  // Set when the SDK loaded but building the map itself threw. Kept as state
  // (not an exception) so it can never reach the route error boundary.
  const [initFailed, setInitFailed] = useState(false);
  const [mapAttempt, setMapAttempt] = useState(0);
  const failed = status === "error" || initFailed;
  const failureReason: GoogleMapsFailureReason | undefined = initFailed ? "init-failure" : loaderReason;
  const ready = status === "ready" && !failed;

  const stale = confirmed ? isPinStale(confirmed.snapshot, addressText) : false;
  const submitted = confirmed && !stale ? confirmed.location : undefined;

  // Anything still in flight when the picker unmounts must not update state.
  useEffect(() => () => session.cancel(), [session]);

  // Keeps the session aware of the street and city in the form, so an address
  // lookup can never land (or stay applied) for text that has since changed.
  // This only reports text; it never starts a lookup.
  const { address: streetText, city: cityText } = addressText;
  useEffect(() => {
    session.setAddressText({ address: streetText, city: cityText });
  }, [session, streetText, cityText]);

  // Creates the map exactly once per sheet visit. Deliberately NOT dependent
  // on the draft pin: moving the pin never rebuilds the map.
  const markerTitle = t.mapMarkerTitle;
  useEffect(() => {
    const container = mapContainerRef.current;
    const maps = window.google?.maps;
    if (status !== "ready" || !open || !container || !maps) return;

    let cancelled = false;
    const draft = session.getState().draft;
    const initialPin = draft ? { lat: draft.latitude, lng: draft.longitude } : undefined;

    let controller: MapPickerController;
    try {
      controller = createMapPickerController(maps, container, {
        center: initialPin ?? DEFAULT_CENTER,
        initialPin,
        zoom: DEFAULT_MAP_ZOOM,
        labels: { markerTitle },
        onUserPin: (position, source) => session.movePin(position, source),
      });
    } catch {
      // Never let an SDK failure escape into React: report it as state and
      // let the sheet show the localized fallback.
      Promise.resolve().then(() => { if (!cancelled) setInitFailed(true); });
      return;
    }
    controllerRef.current = controller;
    // Marker moves requested by the session (keyboard moves, address lookups,
    // rejected positions) are drawn by this controller while it is alive.
    session.attachMarker((position, options) => controller.setPin(position, options));

    return () => {
      cancelled = true;
      session.attachMarker(undefined);
      controller.destroy();
      if (controllerRef.current === controller) controllerRef.current = null;
    };
  }, [status, open, mapAttempt, session, markerTitle]);

  function handleOpenChange(next: boolean) {
    if (next) {
      // Start from the confirmed pin so a cancelled visit never leaks into it.
      session.reset(confirmed?.location);
      setInitFailed(false);
      setUndoText(undefined);
    } else {
      session.cancel();
    }
    setOpen(next);
  }

  function handleRetry() {
    if (initFailed) {
      setInitFailed(false);
      setMapAttempt((value) => value + 1);
    } else {
      retryLoader();
    }
  }

  function failureMessage(): string {
    if (failureReason === "missing-key") return t.mapNotConfigured;
    if (failureReason === "auth-failure") return t.mapAuthFailed;
    return t.mapLoadFailed;
  }

  function handleConfirm() {
    const draft = session.getState().draft;
    if (!draft) return;
    setConfirmed({ location: draft, snapshot: normalizeAddressText(addressText) });
    handleOpenChange(false);
  }

  function handleRemove() {
    setConfirmed(undefined);
  }

  function handleKeepPin() {
    setConfirmed((current) => (current ? { ...current, snapshot: normalizeAddressText(addressText) } : current));
  }

  function handleFind() {
    void session.findAddress(addressText);
  }

  function handlePlaceAtCenter() {
    const center = controllerRef.current?.getMapCenter();
    if (center) session.movePin(center, "center");
  }

  function handleNudge(direction: NudgeDirection) {
    const controller = controllerRef.current;
    const draft = session.getState().draft;
    const base = draft ? { lat: draft.latitude, lng: draft.longitude } : controller?.getMapCenter();
    if (!controller || !base) return;
    session.movePin(nudgePosition(base, direction, controller.getZoom() ?? DEFAULT_MAP_ZOOM), "nudge");
  }

  function handleApplySuggestion() {
    const text = session.applySuggestion();
    if (text === undefined) return;
    setUndoText(addressText.address);
    onApplyAddress(text);
  }

  function handleUndo() {
    if (undoText === undefined) return;
    onApplyAddress(undoText);
    setUndoText(undefined);
    session.revertApplied();
  }

  function statusMessage(): string | undefined {
    if (picker.notice === "outside-area") return t.mapOutsideDeliveryArea;
    if (picker.notice === "invalid-position") return t.mapInvalidPosition;
    switch (picker.forward.status) {
      case "loading": return t.mapFindingAddress;
      case "found": return picker.forward.approximate ? t.mapFoundApproximate : t.mapFoundMoved;
      case "needs-address": return t.mapFindNeedsAddress;
      case "no-result": return t.mapFindNoResult;
      case "outside-area": return t.mapOutsideDeliveryArea;
      case "error": return t.mapFindFailed;
      case "stale": return t.mapFindStale;
    }
    switch (picker.reverse.status) {
      case "loading": return t.mapSuggestionLoading;
      case "no-result": return t.mapSuggestionNoResult;
      case "error": return t.mapSuggestionFailed;
    }
    return undefined;
  }

  const draft = picker.draft;
  const suggestion = picker.reverse.status === "ready" ? picker.reverse : undefined;
  const message = statusMessage();

  return (
    <div>
      {/* Only a pin confirmed for the CURRENT address text is ever submitted. */}
      <input type="hidden" name="latitude" value={submitted?.latitude ?? ""} />
      <input type="hidden" name="longitude" value={submitted?.longitude ?? ""} />
      <input type="hidden" name="formattedAddress" value={submitted?.formattedAddress ?? ""} />
      <input type="hidden" name="placeId" value={submitted?.placeId ?? ""} />

      <Sheet open={open} onOpenChange={handleOpenChange}>
        {confirmed && stale ? (
          <div role="status" className="rounded-lg border bg-muted/50 p-4">
            <div className="flex items-start gap-3">
              <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">{t.mapPinMismatchTitle}</p>
                <p className="mt-0.5 text-sm text-muted-foreground">{t.mapPinMismatchBody}</p>
              </div>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button type="button" variant="outline" size="sm" onClick={handleKeepPin}>
                {t.mapKeepPinForAddress}
              </Button>
              <SheetTrigger render={<Button type="button" variant="outline" size="sm" />}>
                {t.change}
              </SheetTrigger>
              <Button type="button" variant="ghost" size="sm" onClick={handleRemove}>
                {t.remove}
              </Button>
            </div>
          </div>
        ) : confirmed ? (
          <div className="flex items-start gap-3 rounded-lg border bg-background p-4">
            <MapPinnedIcon className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium">{t.mapLocationSelected}</p>
              <p className="mt-0.5 truncate text-sm text-muted-foreground">
                {confirmed.location.formattedAddress ?? `${confirmed.location.latitude.toFixed(5)}, ${confirmed.location.longitude.toFixed(5)}`}
              </p>
            </div>
            <div className="flex shrink-0 gap-2">
              <SheetTrigger render={<Button type="button" variant="outline" size="sm" />}>
                {t.change}
              </SheetTrigger>
              <Button type="button" variant="ghost" size="sm" onClick={handleRemove}>
                {t.remove}
              </Button>
            </div>
          </div>
        ) : (
          <SheetTrigger render={<Button type="button" variant="outline" />}>
            <MapPinIcon />
            {t.refineDeliveryLocationOnMap}
          </SheetTrigger>
        )}

        <SheetContent side="bottom" className="h-[85vh] overflow-y-auto sm:h-[75vh] sm:max-w-none">
          <SheetHeader>
            <SheetTitle>{t.refineDeliveryLocation}</SheetTitle>
            <SheetDescription>
              {t.dragPinText}
            </SheetDescription>
          </SheetHeader>

          <div
            role="region"
            aria-label={t.mapRegionLabel}
            className="relative mx-4 min-h-64 flex-1 overflow-hidden rounded-lg border bg-muted"
          >
            {failed ? (
              <div role="alert" className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
                <TriangleAlertIcon className="size-6 text-muted-foreground" aria-hidden="true" />
                <p className="text-sm font-medium">{t.mapUnavailable}</p>
                <p className="text-sm text-muted-foreground">{failureMessage()}</p>
                <p className="text-sm text-muted-foreground">
                  {t.writtenAddressStillUsed}
                </p>
                {failureReason && isRetryableFailure(failureReason) ? (
                  <Button type="button" variant="outline" size="sm" onClick={handleRetry}>
                    {t.tryAgain}
                  </Button>
                ) : null}
              </div>
            ) : (
              <>
                <div ref={mapContainerRef} className="size-full" />
                {status !== "ready" ? (
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-muted">
                    <Loader2Icon className="size-6 animate-spin text-muted-foreground" aria-hidden="true" />
                    <p className="text-sm text-muted-foreground">{t.loadingMap}</p>
                  </div>
                ) : null}
              </>
            )}
          </div>

          {ready ? (
            <div className="mx-4 space-y-3">
              <p className="text-sm text-muted-foreground">{t.mapKeyboardHelp}</p>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleFind}
                  disabled={picker.forward.status === "loading"}
                >
                  <SearchIcon />
                  {t.mapFindAddress}
                </Button>
                <Button type="button" variant="outline" size="sm" onClick={handlePlaceAtCenter}>
                  <LocateFixedIcon />
                  {t.mapPlacePinAtCenter}
                </Button>
                {/* Geographic directions: keep left = west, right = east in RTL too. */}
                <div role="group" aria-label={t.mapNudgeGroupLabel} dir="ltr" className="flex items-center gap-1">
                  {NUDGES.map(({ direction, Icon, labelKey }) => (
                    <Button
                      key={direction}
                      type="button"
                      variant="outline"
                      size="icon-sm"
                      aria-label={t[labelKey]}
                      title={t[labelKey]}
                      onClick={() => handleNudge(direction)}
                    >
                      <Icon />
                    </Button>
                  ))}
                </div>
              </div>

              <p aria-live="polite" className="min-h-5 text-sm text-muted-foreground">{message}</p>

              {suggestion ? (
                <div className="space-y-2 rounded-lg border bg-background p-3 text-sm">
                  <p className="font-medium">{t.mapSuggestedAddressTitle}</p>
                  <p>{suggestion.suggestion.streetLine}</p>
                  {suggestion.suggestion.formattedAddress !== suggestion.suggestion.streetLine ? (
                    <p className="text-xs text-muted-foreground">{suggestion.suggestion.formattedAddress}</p>
                  ) : null}
                  {addressText.address.trim() ? (
                    <p className="text-muted-foreground">
                      {t.mapCurrentAddressText}: <span className="text-foreground">{addressText.address}</span>
                    </p>
                  ) : null}
                  {suggestion.applied ? (
                    <p className="flex flex-wrap items-center gap-2">
                      <span>{t.mapAddressUpdated}</span>
                      {undoText !== undefined ? (
                        <Button type="button" variant="ghost" size="sm" onClick={handleUndo}>
                          {t.mapUndo}
                        </Button>
                      ) : null}
                    </p>
                  ) : (
                    <>
                      <div className="flex flex-wrap gap-2">
                        <Button type="button" size="sm" onClick={handleApplySuggestion}>
                          {t.mapUseSuggestedAddress}
                        </Button>
                        <Button type="button" variant="outline" size="sm" onClick={() => session.dismissSuggestion()}>
                          {t.mapKeepMyAddress}
                        </Button>
                      </div>
                      <p className="text-xs text-muted-foreground">{t.mapSuggestionUnchangedNote}</p>
                    </>
                  )}
                </div>
              ) : null}

              {draft ? (
                <p className="text-sm text-muted-foreground">
                  {formatMessage(t.pinnedLabel, { location: draft.formattedAddress ?? `${draft.latitude.toFixed(5)}, ${draft.longitude.toFixed(5)}` })}
                </p>
              ) : (
                <p id="map-pin-hint" className="text-sm text-muted-foreground">{t.mapPlacePinFirst}</p>
              )}
            </div>
          ) : null}

          <SheetFooter className="flex-row justify-end gap-2">
            <SheetClose render={<Button type="button" variant="outline" />}>{t.cancel}</SheetClose>
            <Button
              type="button"
              onClick={handleConfirm}
              disabled={!ready || !draft}
              aria-describedby={ready && !draft ? "map-pin-hint" : undefined}
            >
              {t.useThisLocation}
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>
    </div>
  );
}
