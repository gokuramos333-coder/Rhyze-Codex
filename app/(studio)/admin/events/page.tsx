import { paidEventDisplayCounts } from '@/lib/domain/bookings/paid-event-display';
import { AnalyticsRangeControls } from '@/components/admin/AnalyticsRangeControls';
import { FinancialReportView } from '@/components/admin/FinancialReportView';
import { loadFinancialReport, financialReportQuery } from '@/lib/admin/financial-report';
import Link from 'next/link';
import Image from 'next/image';
import { prisma } from '@/lib/db/prisma';
import { resolveClassArtwork } from '@/lib/domain/schedule/class-artwork';
import { confirmedRosterBookingWhere } from '@/lib/domain/bookings/known-cancellations';
import { createClassTemplateAction, deleteClassTemplateAction } from '../classes/actions';
import { occurrenceDurationMinutes, occurrenceLocalTimeZone } from '@/lib/domain/schedule/occurrence-management';
import { sortCatalogByNextOccurrence } from '@/lib/admin/catalog-order';
import { resolveAnalyticsRange } from '@/lib/admin/analytics-range';
import { occurrenceAdminDateTimeLabel } from '@/lib/domain/schedule/occurrence-display';
import { EventReceiptSummary } from '@/components/admin/EventReceiptSummary';
import type { EventReceiptSummary as ReceiptSummary } from '@/lib/admin/event-receipts';
import { isMemberClassEvent, MEMBER_CLASS_EVENT_SLUG, publicEventClassificationWhere } from '@/lib/catalog/member-class-event';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export default async function AdminEventsPage(
  props: { searchParams: Promise<{ saved?: string; error?: string; range?: string; from?: string; to?: string; page?: string; offering?: string; occurrence?: string }> }
) {
  const searchParams = await props.searchParams;
  const range = resolveAnalyticsRange(searchParams);
  const occurrenceRange = range;
  const now = new Date();
  const [eventRows, categories, scheduledOccurrences, nextMemberEvent] = await Promise.all([
    prisma.classTemplate.findMany({
      where: publicEventClassificationWhere(),
      include: {
        occurrences: {
          where: { archivedAt: null },
          orderBy: { startAt: 'asc' },
          take: 1,
          include: {
            instructor: { include: { instructorProfile: true } },
            _count: { select: { bookings: { where: confirmedRosterBookingWhere() } } },
          },
        },
        _count: { select: { occurrences: true } },
      },
      orderBy: { name: 'asc' },
    }),
    prisma.classCategory.findMany({ where: { isActive: true }, orderBy: { name: 'asc' } }),
    prisma.classOccurrence.findMany({
      where: {
        status: 'SCHEDULED',
        startAt: { gte: occurrenceRange.start, lte: occurrenceRange.end },
        template: publicEventClassificationWhere(),
      },
      include: {
        template: { include: { category: true } },
        instructor: { include: { instructorProfile: true } },
        _count: { select: { bookings: { where: confirmedRosterBookingWhere() } } },
      },
      orderBy: { startAt: 'asc' },
    }),
    // Rachel shares a template with historical regular classes. Show her next
    // event's date/price without rewriting that history or its admission rules.
    prisma.classOccurrence.findFirst({
      where: {
        template: { slug: MEMBER_CLASS_EVENT_SLUG, isEvent: false },
        status: 'SCHEDULED', startAt: { gte: now },
      },
      orderBy: { startAt: 'asc' },
      include: {
        instructor: { include: { instructorProfile: true } },
        _count: { select: { bookings: { where: confirmedRosterBookingWhere() } } },
      },
    }),
  ]);
  const report = await loadFinancialReport({ ...searchParams, kind: 'event' }, now,
    scheduledOccurrences.filter(occurrence => isMemberClassEvent(occurrence.template)));
  const events = sortCatalogByNextOccurrence(eventRows.map(event => isMemberClassEvent(event)
    ? { ...event, occurrences: nextMemberEvent ? [nextMemberEvent] : [] }
    : event));
  const paidCounts = await paidEventDisplayCounts([
    ...scheduledOccurrences.map((occurrence) => occurrence.id),
    ...events.flatMap((event) => event.occurrences.map((occurrence) => occurrence.id)),
  ]);
  const upcomingOccurrences = scheduledOccurrences.filter((occurrence) => occurrence.startAt >= now);
  const pastOccurrences = scheduledOccurrences.filter((occurrence) => occurrence.startAt < now);
  return (
    <>
      <p className="text-xs font-black uppercase tracking-[0.3em] text-rhyze-coral">Special experiences</p>
      <h1 className="mt-3 font-display text-6xl tracking-wider">EVENTS</h1>
      <p className="mt-3 max-w-2xl text-rhyze-black/55">Events remain part of the public schedule but are managed separately from recurring studio classes.</p>
      {searchParams.saved && <p className="mt-5 border-l-4 border-emerald-600 bg-emerald-50 p-4 font-bold">Event added. Schedule its date and instructor next.</p>}
      <section className="mt-8 border-t-4 border-rhyze-black bg-white p-5">
        <div className="flex flex-col gap-3">
          <div>
            <p className="text-xs font-black uppercase tracking-[0.25em] text-rhyze-coral">Scheduled events</p>
            <h2 className="mt-2 font-display text-4xl tracking-wider">ALL EVENTS · {occurrenceRange.label}</h2>
            <p className="mt-1 text-sm font-bold text-rhyze-black/50">Every scheduled event occurrence for the selected day, week, month, year, or date range.</p>
          </div>
          <AnalyticsRangeControls basePath="/admin/events" active={occurrenceRange.key} from={searchParams.from} to={searchParams.to} frequencyLabels preservedParams={{kind:'event', ...(searchParams.offering ? {offering:searchParams.offering} : {}), ...(searchParams.occurrence ? {occurrence:searchParams.occurrence} : {})}} />
        </div>
        <div className="mt-5 grid gap-6">
          <EventOccurrenceSection title="UPCOMING" occurrences={upcomingOccurrences} eventSummaries={report.eventSummaries} paidCounts={paidCounts} />
          <EventOccurrenceSection title="PAST" occurrences={pastOccurrences} past eventSummaries={report.eventSummaries} paidCounts={paidCounts} />
          {!scheduledOccurrences.length && <p className="border border-black/10 p-5 text-sm font-bold text-rhyze-black/50">No scheduled events in this range.</p>}
        </div>
      </section>
      <FinancialReportView report={report} basePath="/admin/events" preservedParams={{ kind: 'event' }} />
      <form action={createClassTemplateAction} className="mt-8 grid gap-4 border-t-4 border-rhyze-gold bg-white p-6 md:grid-cols-2">
        <input type="hidden" name="isEvent" value="on" />
        <Field name="name" label="Event name" />
        <label className="grid gap-2"><Span>Category</Span><select name="categoryId" required className="min-h-12 border px-3">{categories.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <Field name="durationMinutes" label="Duration (minutes)" type="number" value="75" />
        <Field name="defaultCapacity" label="Capacity" type="number" value="25" />
        <Field name="dropInPrice" label="Event price" type="number" value="30" />
        <Field name="imageUrl" label="Image path / URL" required={false} />
        <label className="grid gap-2"><Span>Upload photo</Span><input name="image" type="file" accept="image/jpeg,image/png" className="min-h-12 border bg-rhyze-orange/10 p-3" /></label>
        <label className="grid gap-2 md:col-span-2"><Span>Description</Span><textarea name="description" required className="min-h-28 border p-3" /></label>
        <button className="min-h-12 bg-rhyze-gradient px-5 text-xs font-black uppercase tracking-widest md:col-span-2">Add event</button>
      </form>
      <div className="mt-8 grid gap-3">
        {events.map((event) => {
          const occurrence = event.occurrences[0];
          const memberClassEvent = isMemberClassEvent(event);
          const priceCents = memberClassEvent ? occurrence?.priceCents ?? event.dropInPriceCents : event.dropInPriceCents;
          const signups = occurrence ? paidCounts.get(occurrence.id) ?? (occurrence._count.bookings + occurrence.historicalSignupCount) : 0;
          return (
          <article key={event.id} className="grid gap-3 border-l-4 border-rhyze-gold bg-white p-5 md:grid-cols-[1fr_auto] md:items-center">
            <div className="grid gap-4 sm:grid-cols-[3.5rem_1fr] sm:items-center">
                <Image
                  src={resolveClassArtwork({ ...occurrence, template: event })}
                  alt=""
                  width={56}
                  height={56}
                  unoptimized={resolveClassArtwork({ ...occurrence, template: event }).startsWith('/api/media/')}
                  className="h-14 w-14 object-cover"
                />
              <div>
              <h2 className="font-display text-3xl tracking-wider">{event.name}</h2>
              <p className="mt-2 text-sm">${((priceCents || 0) / 100).toFixed(2)} · {occurrence ? occurrenceDurationMinutes(occurrence) : event.durationMinutes} minutes · {event._count.occurrences} dates · {signups} signups</p>
              {memberClassEvent && <p className="mt-2 text-sm font-bold">Accepts event credits, class credits, active 7-day trials and VIP unlimited access.</p>}
              <p className="mt-2 text-xs font-black uppercase text-rhyze-coral">{occurrence ? occurrence.startAt.toLocaleString('en-US', { timeZone: occurrenceLocalTimeZone(), dateStyle: 'medium', timeStyle: 'short' }) : memberClassEvent ? 'No upcoming date' : 'Date not scheduled'}</p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {occurrence && (
                <Link href={`/admin/schedule/${occurrence.id}/roster`} className="border border-rhyze-orange px-3 py-2 text-xs font-black uppercase text-rhyze-coral">Attendees</Link>
              )}
              <Link href={`/admin/classes/${event.id}`} className="border border-rhyze-orange px-3 py-2 text-xs font-black uppercase text-rhyze-coral">Edit</Link>
              <Link href="/admin/schedule" className="border border-rhyze-black px-3 py-2 text-xs font-black uppercase">Add date</Link>
              <form action={deleteClassTemplateAction}><input type="hidden" name="id" value={event.id} /><button className="border border-rhyze-coral px-3 py-2 text-xs font-black uppercase text-rhyze-coral">Delete</button></form>
            </div>
          </article>
        )})}
      </div>
    </>
  );
}
function EventOccurrenceSection({ title, occurrences, past = false, eventSummaries, paidCounts }: { paidCounts: ReadonlyMap<string, number>; eventSummaries: ReceiptSummary[]; title: string; occurrences: Array<{ id: string; startAt: Date; timezone: string; capacity: number; historicalSignupCount: number; template: { id: string; slug: string; isEvent: boolean; name: string; category: { name: string } }; instructor: { name: string | null } | null; _count: { bookings: number } }>; past?: boolean }) {
  if (!occurrences.length) return null;
  return (
    <section>
      <h3 className="text-xs font-black uppercase tracking-[0.25em] text-rhyze-black/45">{title}</h3>
      <div className="mt-3 grid gap-3">
        {occurrences.map((occurrence) => {
          const memberClassEvent = isMemberClassEvent(occurrence.template);
          const eventSummary = eventSummaries.find(item => item.occurrenceId === occurrence.id);
          const entriesQuery = financialReportQuery({ range: 'custom', from: eventSummary?.from, to: eventSummary?.to, occurrence: occurrence.id });
          return (
            <article key={occurrence.id} className={`grid gap-3 border border-black/10 p-4 ${past ? 'bg-rhyze-black/5' : 'bg-white'}`}>
              <div>
                <p className="text-xs font-black uppercase tracking-widest text-rhyze-coral">{occurrenceAdminDateTimeLabel(occurrence)} · {occurrence.template.category.name}</p>
                <h3 className="mt-1 font-display text-3xl tracking-wider">{occurrence.template.name}</h3>
                <p className="mt-1 text-sm text-rhyze-black/55">{occurrence.instructor?.name || 'TBA'} · {paidCounts.get(occurrence.id) ?? (occurrence._count.bookings + occurrence.historicalSignupCount)}/{occurrence.capacity} signups</p>
                {memberClassEvent && <p className="mt-2 text-sm">Accepts event credits, class credits, active 7-day trials and VIP unlimited access. Paid tickets are listed in Sales under class purchases.</p>}
                <EventReceiptSummary summary={eventSummary} />
              </div>
              <div className="flex flex-wrap gap-2">
                <Link href={`/admin/payments?${entriesQuery}`} className="border border-rhyze-coral px-4 py-2 text-xs font-black uppercase tracking-widest">Financial entries</Link>
                <Link href={`/admin/schedule/${occurrence.id}`} className="border border-rhyze-black px-4 py-2 text-xs font-black uppercase tracking-widest">Manage</Link>
                {memberClassEvent && <Link href={`/admin/classes/${occurrence.template.id}`} className="border border-rhyze-black px-4 py-2 text-xs font-black uppercase tracking-widest">Edit photo &amp; description</Link>}
                <Link href={`/admin/schedule/${occurrence.id}`} className="border border-rhyze-black px-4 py-2 text-xs font-black uppercase tracking-widest">Duplicate / choose date</Link>
                <Link href={`/admin/schedule/${occurrence.id}/roster`} className="border border-rhyze-orange px-4 py-2 text-xs font-black uppercase tracking-widest text-rhyze-coral">Attendees</Link>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
function Span({ children }: { children: React.ReactNode }) { return <span className="text-xs font-black uppercase tracking-widest">{children}</span>; }
function Field({ name, label, type = 'text', value, required = true }: { name: string; label: string; type?: string; value?: string; required?: boolean }) { return <label className="grid gap-2"><Span>{label}</Span><input name={name} type={type} defaultValue={value} required={required} className="min-h-12 border px-3" /></label>; }
