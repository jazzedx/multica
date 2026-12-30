"use client";

import type { AiDeliveryEvent } from "./ai-delivery-board-model";
import { useAiDeliveryBoardT } from "./i18n";

export function EventStream({ events }: { events: AiDeliveryEvent[] }) {
  const { t } = useAiDeliveryBoardT();
  return (
    <footer className="event-stream" aria-label={t(($) => $.event_stream)}>
      <div className="events-label">
        <span className="dot" />
        {t(($) => $.event_stream)}
      </div>
      <div className="events-track">
        {events.map((event, index) => (
          <div key={`${event.time}-${index}`} className="event-item">
            <span className="event-time">{event.time}</span>
            <span className="event-actor">{event.actor}</span>
            <span className="event-text">{event.text}</span>
            <span className={`event-tag tone-${event.tone}`}>{event.tag}</span>
          </div>
        ))}
      </div>
    </footer>
  );
}
