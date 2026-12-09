import {
  type DriverApplicationDetailsDto,
  DriverApplicationDetailsSchema,
  type DriverApplicationDto,
  type DriverApplicationEventDto,
  type DriverApplicationField,
  type DriverApplicationProblemDto,
  type DriverDocumentDto,
} from '@mezon/contracts';
import {
  type DriverApplicationEventRow,
  type DriverApplicationRow,
  type DriverDocumentRow,
  resolveIntlDateKey,
} from '@mezon/db-cloud';
import type { UnixMs } from '@mezon/domain';
import type { DriverRules } from './driver-settings.js';

export function parseDetails(json: string): DriverApplicationDetailsDto {
  try {
    const parsed = DriverApplicationDetailsSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
}

/** Today's calendar date where the rules say document dates are counted. */
export function todayFor(rules: DriverRules, nowMs: UnixMs): string {
  try {
    return resolveIntlDateKey(nowMs, rules.timezone);
  } catch {
    return resolveIntlDateKey(nowMs, 'Asia/Tashkent');
  }
}

/** Full years between two `YYYY-MM-DD` dates. */
export function fullYearsBetween(from: string, to: string): number {
  const years = Number(to.slice(0, 4)) - Number(from.slice(0, 4));
  return to.slice(5) < from.slice(5) ? years - 1 : years;
}

const isExpired = (doc: DriverDocumentRow, today: string): boolean =>
  doc.expiresOn !== null && doc.expiresOn < today;

function hasField(
  field: DriverApplicationField,
  application: DriverApplicationRow,
  details: DriverApplicationDetailsDto,
): boolean {
  if (field === 'birthDate') return application.birthDate !== null;
  if (field === 'pinfl') return application.pinfl !== null;
  return details[field] !== undefined;
}

export interface DriverEvaluation {
  readonly problems: DriverApplicationProblemDto[];
  /** Approved, and no required document is expired or rejected. */
  readonly mayWork: boolean;
}

/**
 * Compares an application with the rules in force. The same check answers three questions:
 * may the driver send it, may staff approve it, and may an approved driver work today.
 */
export function evaluateApplication(input: {
  readonly application: DriverApplicationRow;
  readonly documents: readonly DriverDocumentRow[];
  readonly rules: DriverRules;
  readonly today: string;
}): DriverEvaluation {
  const { application, documents, rules, today } = input;
  const details = parseDetails(application.detailsJson);
  const problems: DriverApplicationProblemDto[] = [];

  if (!rules.transports.includes(application.transport)) {
    problems.push({ code: 'TRANSPORT_NOT_OPEN', subject: application.transport });
  }
  for (const field of rules.requiredFields[application.transport]) {
    if (!hasField(field, application, details)) {
      problems.push({ code: 'FIELD_MISSING', subject: field });
    }
  }
  if (
    application.birthDate !== null &&
    fullYearsBetween(application.birthDate, today) < rules.minAgeYears
  ) {
    problems.push({ code: 'TOO_YOUNG', subject: 'birthDate' });
  }

  const expiring = new Set(rules.documentKinds.filter((k) => k.expires).map((k) => k.key));
  const byKind = new Map(documents.map((d) => [d.kind, d]));
  let blocksWork = false;
  for (const kind of rules.requiredDocuments[application.transport]) {
    const doc = byKind.get(kind);
    if (!doc) {
      problems.push({ code: 'DOCUMENT_MISSING', subject: kind });
    } else if (doc.status === 'rejected') {
      problems.push({ code: 'DOCUMENT_REJECTED', subject: kind });
      blocksWork = true;
    } else if (isExpired(doc, today)) {
      problems.push({ code: 'DOCUMENT_EXPIRED', subject: kind });
      blocksWork = true;
    } else if (expiring.has(kind) && doc.expiresOn === null) {
      problems.push({ code: 'DOCUMENT_EXPIRY_MISSING', subject: kind });
    }
  }
  // A rule added later (a new required field or document) shows up as a problem to fix but does
  // not stop people who are already working; an expired or rejected document does.
  return { problems, mayWork: application.status === 'approved' && !blocksWork };
}

export function toApplicationDto(row: DriverApplicationRow): DriverApplicationDto {
  return {
    id: row.id,
    status: row.status,
    transport: row.transport,
    regionId: row.regionId,
    fullName: row.fullName,
    birthDate: row.birthDate,
    pinfl: row.pinfl,
    details: parseDetails(row.detailsJson),
    reasonCode: row.reasonCode,
    reasonText: row.reasonText,
    submitCount: row.submitCount,
    submittedAtMs: row.submittedAtMs,
    decidedAtMs: row.decidedAtMs,
    createdAtMs: row.createdAtMs,
    updatedAtMs: row.updatedAtMs,
  };
}

export function toDocumentDto(row: DriverDocumentRow, today: string): DriverDocumentDto {
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    documentNumber: row.documentNumber,
    issuedOn: row.issuedOn,
    expiresOn: row.expiresOn,
    isExpired: isExpired(row, today),
    contentType: row.contentType,
    sizeBytes: row.sizeBytes,
    rejectReason: row.rejectReason,
    uploadedAtMs: row.createdAtMs,
    reviewedAtMs: row.reviewedAtMs,
  };
}

export function toEventDto(row: DriverApplicationEventRow): DriverApplicationEventDto {
  return {
    action: row.action,
    fromStatus: row.fromStatus,
    toStatus: row.toStatus,
    reasonCode: row.reasonCode,
    reasonText: row.reasonText,
    actorKind: row.actorKind,
    atMs: row.createdAtMs,
  };
}
