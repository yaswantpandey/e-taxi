import { useT } from '../i18n';

const GREEN = 'bg-emerald-100 text-emerald-800';
const AMBER = 'bg-amber-100 text-amber-800';
const RED = 'bg-red-100 text-red-800';
const GREY = 'bg-slate-200 text-slate-800';
const BLUE = 'bg-sky-100 text-sky-800';

const STYLES = {
  // captain approval / documents
  PENDING: AMBER, APPROVED: GREEN, REJECTED: RED, SUSPENDED: GREY,
  // users
  ACTIVE: GREEN, BLOCKED: RED,
  // rides
  SEARCHING: BLUE, ACCEPTED: BLUE, ARRIVED: BLUE, STARTED: BLUE, COMPLETED: GREEN, CANCELLED: GREY, NO_CAPTAIN: GREY,
  // payments
  PAID: GREEN, CAPTURED: GREEN, CREATED: AMBER, FAILED: RED, REFUNDED: GREY, PARTIALLY_REFUNDED: AMBER,
  // disputes
  OPEN: AMBER, IN_REVIEW: BLUE, RESOLVED: GREEN,
};

export default function StatusBadge({ status }) {
  const t = useT();
  const fallback = status?.toLowerCase().replace(/_/g, ' ');
  const key = `status.${status}`;
  const label = t(key);
  return (
    <span className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-medium ${STYLES[status] || 'bg-slate-100'}`}>
      {label === key ? fallback : label}
    </span>
  );
}
