// These are two individual demo sessions in New Jersey. Never apply by weekday or template alone.
const starts = new Map([
  ['schedule-import-0c9783dc0374fef60e8b266721b1', Date.parse('2027-01-04T17:10:00-05:00')],
  ['schedule-import-b3223e9bb03a9cdb7e66786f7766', Date.parse('2027-01-05T09:00:00-05:00')],
]);
export const bellBodyDemoIds = [...starts.keys()];
export function isBellBodyDemo(o?: {
  id?: string; templateId?: string; instructorId?: string | null; startAt?: Date;
  archivedAt?: Date | null; template: { name?: string; isEvent?: boolean; isActive?: boolean; archivedAt?: Date | null };
} | null) {
  return !!o?.id && !!o.startAt && starts.get(o.id) === +o.startAt &&
    o.templateId === 'cmrykl6le0004w9219yjmyjig' && o.instructorId === 'cmsd9ulbd0000k0096sb35oow' &&
    o.template.isEvent === false && o.template.isActive !== false && !o.archivedAt && !o.template.archivedAt;
}
