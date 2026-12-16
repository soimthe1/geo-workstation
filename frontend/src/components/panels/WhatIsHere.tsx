import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { MapPin } from 'lucide-react';
import { api } from '@/api/client';
import { useWorkstationStore } from '@/store/workstationStore';
import type { GeocodePlace } from '@/types/domain';

/**
 * "What is at this position", asked of the installation's place index.
 *
 * Shared between the coordinate tools and the Properties panel, because the question is the same
 * one in both: a coordinate on its own is only meaningful to somebody who already knows the
 * ground, and this is what turns it into a sentence.
 *
 * It is written to have three quiet failure modes rather than one loud one:
 *
 *   - **No index installed.** The whole control renders nothing. Nothing has gone wrong — this
 *     application ran without a geocoder for its entire life — so there is nothing to report.
 *   - **Index unreachable.** A line of muted text. The position, and everything else on the
 *     panel, still works.
 *   - **Nothing named there.** Also a line of muted text, and explicitly *not* a warning: most of
 *     the world's surface has no name on it, and over open country that is the correct answer.
 */
export function WhatIsHere({ latitude, longitude, compact = false }: {
  latitude: number;
  longitude: number;
  /** Renders without its own heading, for a panel that has already introduced the section. */
  compact?: boolean;
}) {
  const rememberPlace = useWorkstationStore(s => s.rememberPlace);

  const [place, setPlace] = useState<GeocodePlace | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Asked once for the session: whether an installation has a place index does not change while
  // the application is open, and it decides whether this control exists at all.
  const { data: status } = useQuery({
    queryKey: ['geocode-status'], queryFn: api.geocodeStatus, staleTime: Infinity, retry: false,
  });

  // A new position invalidates the last answer, so the panel never names somewhere it is no
  // longer describing.
  useEffect(() => { setPlace(null); setNote(null); }, [latitude, longitude]);

  if (status?.configured === false) return null;

  const lookUp = async () => {
    setBusy(true);
    setNote(null);
    const response = await api.geocodeReverse(latitude, longitude);
    setBusy(false);

    if (!response.configured) { setNote('No place index is configured on this installation.'); return; }
    if (response.detail) { setNote(response.detail); return; }
    if (!response.results.length) { setNote('Nothing is named at this position.'); return; }

    setPlace(response.results[0]);
    rememberPlace(response.results[0]);
  };

  return (
    <div className={compact ? '' : 'mt-3'}>
      <div className="mb-1 flex items-center gap-2">
        {!compact && <span className="label mb-0">What is here</span>}
        <button className="tool-button ml-auto" disabled={busy} onClick={() => void lookUp()}
          title="Ask this installation's place index what is at this position">
          <MapPin size={13}/>{busy ? 'Looking up…' : 'What is here'}
        </button>
      </div>

      {place && (
        <div className="card p-2.5 text-xs">
          <div className="flex items-start gap-2">
            <span className="min-w-0 flex-1">
              <b>{place.name}</b>
              {/* Shown beside the primary name rather than instead of it: the record may lead in
                  either script, and an operator should see the one they did not search in. */}
              {place.name_ar && place.name_ar !== place.name && (
                <span dir="rtl" className="ms-2" style={{ color: 'var(--muted)' }}>{place.name_ar}</span>
              )}
              <div className="text-2xs" style={{ color: 'var(--muted)' }}>{place.context}</div>
            </span>
            {place.label && <span className="badge shrink-0">{place.label}</span>}
          </div>
          {place.distance_m != null && (
            <div className="mt-1 text-2xs" style={{ color: 'var(--muted)' }}>
              {/* The distance is the whole answer. A street name 400 m away means something very
                  different from one 8 m away, and only the number tells them apart. */}
              {place.distance_m < 1000
                ? `${place.distance_m.toFixed(0)} m away`
                : `${(place.distance_m / 1000).toFixed(2)} km away`}
            </div>
          )}
          {place.licence && (
            <div className="mt-1 text-2xs" style={{ color: 'var(--muted)' }}>{place.licence}</div>
          )}
        </div>
      )}

      {note && <p className="text-2xs" style={{ color: 'var(--muted)' }}>{note}</p>}
    </div>
  );
}
