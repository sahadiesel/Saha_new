import {
  collection,
  deleteField,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type DocumentReference,
  type Firestore,
  type WriteBatch,
} from 'firebase/firestore';
import type { BillingRun, Customer, Document } from '@/lib/types';
import { sanitizeForFirestore } from '@/lib/utils';
import {
  fpBillingRunCreatedMain,
  fpBillingRunCreatedSeparate,
} from '@/lib/billing-run-field-paths';

/** ยอดมีทิศทาง: ใบลดหนี้เป็นค่าลบ (หักจากยอดเก็บ) ใบอื่นเป็นบวก */
export function billingSignedGrandTotal(doc: Document): number {
  if (doc.docType === 'CREDIT_NOTE') return -(doc.grandTotal || 0);
  return doc.grandTotal || 0;
}

export function billingDocLineLabel(inv: Document): string {
  if (inv.docType === 'TAX_INVOICE') return 'ใบกำกับภาษี';
  if (inv.docType === 'DELIVERY_NOTE') return 'ใบส่งของ';
  if (inv.docType === 'CREDIT_NOTE') return 'ใบลดหนี้';
  if (inv.docType === 'DEBIT_NOTE') return 'ใบเพิ่มหนี้';
  return 'เอกสาร';
}

/** เอกสารที่รวมในรอบวางบิล (เครดิต + ใบลด/เพิ่มหนี้ที่ไม่ใช่เงินสด) */
export function isUnpaidBillingCandidate(doc: Document): boolean {
  if (['PAID', 'CANCELLED', 'REJECTED'].includes(doc.status)) return false;
  if (doc.docType === 'TAX_INVOICE' || doc.docType === 'DELIVERY_NOTE') {
    return doc.paymentTerms === 'CREDIT';
  }
  if (doc.docType === 'CREDIT_NOTE' || doc.docType === 'DEBIT_NOTE') {
    return doc.paymentTerms !== 'CASH';
  }
  return false;
}

/**
 * ชื่อ/ที่อยู่บนใบวางบิลต้องตรง snapshot บนบิลต้นทาง (ใบกำกับ/ใบส่งของ/ลดหนี้ ฯลฯ)
 * ไม่ใช้ customer จากแถวรวมใน batch ที่อาจเป็นบริษัทแม่คนละชื่อกับบิลจริง
 */
export function customerForBillingNoteDocument(groupInvoices: Document[], rowCustomer: Customer): Customer {
  if (groupInvoices.length === 0) return rowCustomer;
  const sorted = [...groupInvoices].sort((a, b) => {
    const da = String(a.docDate || '');
    const db = String(b.docDate || '');
    const cmp = da.localeCompare(db);
    if (cmp !== 0) return cmp;
    return String(a.docNo || '').localeCompare(String(b.docNo || ''));
  });
  const inv = sorted[0]!;
  const snap = inv.customerSnapshot;
  if (!snap) return rowCustomer;
  const cid = (inv.customerId || snap.id || rowCustomer.id) as string;
  /** snapshot จากบิลต้นทางทับชื่อแถวรวม / ชื่อสังเคราะห์ (แยก …) เพื่อให้ใบวางบิลตรงใบกำกับภาษี */
  return { ...rowCustomer, ...snap, id: cid } as Customer;
}

export type BillingCreatedNotes = { main?: string; separate?: Record<string, string> };

/** แถวก่อน/หลังแยกเป็นหลายแถวในตาราง */
export interface BillingTableRow {
  customer: Customer;
  includedInvoices: Document[];
  deferredInvoices: Document[];
  separateGroups: Record<string, Document[]>;
  totalIncludedAmount: number;
  createdNoteIds?: BillingCreatedNotes;
  /** โน้ตใบวางบิลจริงของ bucket ต้นทาง (ก่อน ::split::) */
  parentBillingNotesSnapshot?: BillingCreatedNotes | null;
  billingTargetBucketId?: string;
  splitInvoiceGroupKey?: string;
  /** เฉพาะแถวหลัก: มีแถวลูกแยกกลุ่มใดบ้าง */
  splitSubgroupKeys?: string[];
  warnings?: string[];
  mergedFollowerCount?: number;
  /** แถวที่แสดงบิลถูกเลื่อนไปเดือนถัดไป */
  isDeferredRow?: boolean;
  deferredUntilMonth?: string;
  /** บิลที่ยังไม่อยู่ในใบวางบิลของแถวหลัก (ค้างสร้าง) */
  isRemainderRow?: boolean;
}

export function bucketHasAnyCreatedNote(n?: BillingCreatedNotes | null): boolean {
  if (!n) return false;
  if (n.main) return true;
  return Object.values(n.separate || {}).some(Boolean);
}

/**
 * คีย์ของบิลที่แยกเป็นใบวางบิลของตัวเอง
 * ใช้เลขที่เอกสารเมื่อไม่ซ้ำ เพื่อให้อ่านในตารางได้
 */
export function billingSoloSeparateKey(invoice: Document, peers: Document[]): string {
  const docNo = String(invoice.docNo || "").trim();
  const dup = peers.filter((peer) => String(peer.docNo || "").trim() === docNo).length > 1;
  if (!docNo || dup) return `ใบ:${invoice.id}`;
  return docNo;
}

/** ชื่อที่ควรขึ้นบนใบวางบิลของบิลนี้ ถ้ายังไม่ได้กำหนดชื่อเอง */
export function billingInvoiceHeadingName(invoice: Document): string {
  const snap = invoice.customerSnapshot;
  if (!snap) return "";
  const tax = String(snap.taxName || "").trim();
  const name = String(snap.name || "").trim();
  if (snap.useTax) return tax || name;
  return name || tax;
}

/** ชื่อบนใบวางบิลของบิลที่แยก — คนละใบได้คนละชื่อ โดยไม่ทำให้บิลไปรวมกัน */
export function applyBillingNoteTitle(customer: Customer, title?: string): Customer {
  const name = String(title || "").trim();
  if (!name) return customer;
  return { ...customer, name, taxName: name };
}

/** คีย์แถวของบิลที่แยก หนึ่งบิลต่อหนึ่งใบวางบิลเสมอ */
export function billingPerInvoiceSeparateKey(invoiceId: string): string {
  return `ใบ:${invoiceId}`;
}

/**
 * บิลที่กดแยกต้องได้แถวของตัวเอง แม้เดิมจะใช้ชื่อกลุ่มเดียวกัน
 * ชื่อที่พิมพ์บนใบไม่ใช่กุญแจรวมกลุ่ม
 */
export function expandUngroupedSeparateGroups(
  separateGroups: Record<string, Document[]>
): Record<string, Document[]> {
  const next: Record<string, Document[]> = {};
  for (const groupInvoices of Object.values(separateGroups)) {
    for (const inv of groupInvoices) {
      next[billingPerInvoiceSeparateKey(inv.id)] = [inv];
    }
  }
  return next;
}

/**
 * ใบวางบิลใบเดียวที่ครอบหลายแถวที่แยกแล้ว ยังไม่ใช่ใบของแถวนั้น
 * ถอดเลขที่ออกจากแถว เพื่อให้ออกใบใหม่คนละใบได้
 */
export function billingRowsDetachSharedNoteDisplay(rows: BillingTableRow[]): BillingTableRow[] {
  const owners = new Map<string, string[]>();
  for (const row of rows) {
    for (const inv of row.includedInvoices) {
      const noteId = String(inv.billingNoteId || "").trim();
      if (!noteId) continue;
      const list = owners.get(noteId) || [];
      list.push(inv.id);
      owners.set(noteId, list);
    }
  }
  return rows.map((row) => {
    if (!row.splitInvoiceGroupKey) return row;
    const noteIds = billingNoteIdsOnInvoices(row.includedInvoices);
    if (noteIds.length !== 1) return row;
    const all = owners.get(noteIds[0]!) || [];
    const mine = new Set(row.includedInvoices.map((inv) => inv.id));
    const exclusive = all.length === mine.size && all.every((id) => mine.has(id));
    if (exclusive) return row;
    return {
      ...row,
      createdNoteIds: undefined,
      includedInvoices: row.includedInvoices.map((inv) => ({
        ...inv,
        billingNoteId: undefined,
        billingNoteNo: undefined,
      })),
    };
  });
}

export function applyBillingNoteTitlesToRows(
  rows: BillingTableRow[],
  titles?: Record<string, string>
): BillingTableRow[] {
  if (!titles) return rows;
  return rows.map((row) => {
    if (!row.splitInvoiceGroupKey || row.includedInvoices.length !== 1) return row;
    const title = String(titles[row.includedInvoices[0]!.id] || "").trim();
    if (!title) return row;
    return { ...row, customer: applyBillingNoteTitle(row.customer, title) };
  });
}

/** แถวหลักที่บิลถูกย้ายไปแถวแยกหมดแล้ว — ไม่ใช่แถวที่ออกใบวางบิลได้ */
export function billingRowIsEmptySplitParent(row: BillingTableRow): boolean {
  return (
    !row.splitInvoiceGroupKey &&
    (row.splitSubgroupKeys?.length ?? 0) > 0 &&
    row.includedInvoices.length === 0 &&
    row.deferredInvoices.length === 0
  );
}

/** แยกแต่ละกลุ่ม "แยก" เป็นแถวตารางของตัวเอง */
export function explodeSeparateSubRows(row: BillingTableRow): BillingTableRow[] {
  const baseBucket = row.customer.id;
  const keys = Object.keys(row.separateGroups);
  const parentNotes = row.createdNoteIds;
  if (keys.length === 0) {
    return [
      {
        ...row,
        parentBillingNotesSnapshot: parentNotes,
        billingTargetBucketId: undefined,
        splitInvoiceGroupKey: undefined,
        splitSubgroupKeys: undefined,
      },
    ];
  }

  const c = row.customer;

  const mainRow: BillingTableRow = {
    ...row,
    separateGroups: {},
    splitSubgroupKeys: keys,
    totalIncludedAmount: row.includedInvoices.reduce((s, i) => s + billingSignedGrandTotal(i), 0),
    parentBillingNotesSnapshot: parentNotes,
    billingTargetBucketId: baseBucket,
    splitInvoiceGroupKey: undefined,
    createdNoteIds: parentNotes,
  };

  const subRows: BillingTableRow[] = keys.map((key) => {
    const invs = row.separateGroups[key]!;
    const virtualId = `${baseBucket}::split::${key}`;
    const sepId = parentNotes?.separate?.[key];
    const fromInvoices = customerForBillingNoteDocument(invs, c);
    const nextCustomer = { ...fromInvoices, id: virtualId } as Customer;

    return {
      ...row,
      customer: nextCustomer,
      includedInvoices: invs,
      deferredInvoices: [],
      separateGroups: {},
      totalIncludedAmount: invs.reduce((s, i) => s + billingSignedGrandTotal(i), 0),
      createdNoteIds: sepId ? { main: sepId, separate: {} } : undefined,
      parentBillingNotesSnapshot: parentNotes,
      warnings: row.warnings,
      mergedFollowerCount: 0,
      splitSubgroupKeys: undefined,
      billingTargetBucketId: baseBucket,
      splitInvoiceGroupKey: key,
    };
  });

  return [mainRow, ...subRows];
}

function cloneBillingRowCustomer(row: BillingTableRow, virtualId: string): Customer {
  return { ...row.customer, id: virtualId } as Customer;
}

function invoicesOnCreatedNote(
  invoices: Document[],
  noteId: string | undefined,
  noteInvoiceIds?: Record<string, string[]>
): { billed: Document[]; leftover: Document[] } {
  if (!noteId) return { billed: [], leftover: invoices };
  const listed = noteInvoiceIds?.[noteId];
  if (listed && listed.length > 0) {
    const onNote = new Set(listed.map(String));
    return {
      billed: invoices.filter((inv) => onNote.has(inv.id)),
      leftover: invoices.filter((inv) => !onNote.has(inv.id)),
    };
  }
  return {
    billed: invoices.filter((inv) => String(inv.billingNoteId || "").trim() === noteId),
    leftover: invoices.filter((inv) => String(inv.billingNoteId || "").trim() !== noteId),
  };
}

/** แยกแถวเลื่อน / บิลค้างที่ยังไม่ได้อยู่ในใบวางบิล ออกจากแถวที่สร้างแล้ว */
export function explodeDeferredAndUnbilledRows(
  row: BillingTableRow,
  monthId: string,
  noteInvoiceIds?: Record<string, string[]>
): BillingTableRow[] {
  if (row.splitInvoiceGroupKey || row.isDeferredRow || row.isRemainderRow) {
    return [row];
  }

  const bucket = billingTargetBucket(row);
  const nextMonth = shiftBillingMonthId(monthId, 1);
  const out: BillingTableRow[] = [];

  const { billed, leftover } = invoicesOnCreatedNote(
    row.includedInvoices,
    row.createdNoteIds?.main,
    noteInvoiceIds
  );

  const hasBilled = billed.length > 0;
  const mainInvoices = hasBilled ? billed : leftover;
  const remainderInvoices = hasBilled ? leftover : [];

  if (mainInvoices.length > 0 || (row.splitSubgroupKeys?.length ?? 0) > 0) {
    out.push({
      ...row,
      includedInvoices: mainInvoices,
      deferredInvoices: [],
      totalIncludedAmount: mainInvoices.reduce((s, i) => s + billingSignedGrandTotal(i), 0),
      createdNoteIds: hasBilled ? row.createdNoteIds : undefined,
    });
  }

  if (remainderInvoices.length > 0) {
    out.push({
      ...row,
      customer: cloneBillingRowCustomer(row, `${bucket}::open`),
      includedInvoices: remainderInvoices,
      deferredInvoices: [],
      separateGroups: {},
      totalIncludedAmount: remainderInvoices.reduce((s, i) => s + billingSignedGrandTotal(i), 0),
      createdNoteIds: undefined,
      parentBillingNotesSnapshot: row.createdNoteIds,
      mergedFollowerCount: 0,
      splitSubgroupKeys: undefined,
      billingTargetBucketId: bucket,
      splitInvoiceGroupKey: "ค้าง",
      isRemainderRow: true,
    });
  }

  for (const inv of row.deferredInvoices) {
    const until = String(inv.billingDeferUntilMonth || "").trim() || nextMonth;
    out.push({
      ...row,
      customer: cloneBillingRowCustomer(row, `${bucket}::defer::${inv.id}`),
      includedInvoices: [inv],
      deferredInvoices: [inv],
      separateGroups: {},
      totalIncludedAmount: billingSignedGrandTotal(inv),
      createdNoteIds: undefined,
      parentBillingNotesSnapshot: row.createdNoteIds,
      mergedFollowerCount: 0,
      splitSubgroupKeys: undefined,
      billingTargetBucketId: bucket,
      splitInvoiceGroupKey: undefined,
      isDeferredRow: true,
      deferredUntilMonth: until,
    });
  }

  return out.length > 0 ? out : [row];
}

export function explodeBillingTableRows(
  row: BillingTableRow,
  monthId: string,
  noteInvoiceIds?: Record<string, string[]>
): BillingTableRow[] {
  return explodeSeparateSubRows(row)
    .flatMap((part) => explodeDeferredAndUnbilledRows(part, monthId, noteInvoiceIds))
    .filter((part) => part.isDeferredRow || part.includedInvoices.length > 0 || !billingRowIsEmptySplitParent(part));
}

export function billingRowDisplayKey(row: BillingTableRow): string {
  if (row.isDeferredRow) {
    return `${billingTargetBucket(row)}::defer::${row.includedInvoices[0]?.id || row.customer.id}`;
  }
  if (row.isRemainderRow || row.splitInvoiceGroupKey) {
    return `${billingTargetBucket(row)}::split::${row.splitInvoiceGroupKey}`;
  }
  return billingTargetBucket(row);
}

export function billingRowBillCount(row: BillingTableRow): number {
  return row.includedInvoices.length;
}

export function billingNoteIdsOnInvoices(invoices: Document[]): string[] {
  const ids: string[] = [];
  for (const inv of invoices) {
    const id = String(inv.billingNoteId || '').trim();
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** ทุกบิลในกลุ่มชี้ใบวางบิลใบเดียวกัน */
export function unanimousBillingNoteId(invoices: Document[]): string | undefined {
  if (invoices.length === 0) return undefined;
  const ids = billingNoteIdsOnInvoices(invoices);
  if (ids.length !== 1) return undefined;
  const only = ids[0]!;
  if (!invoices.every((inv) => String(inv.billingNoteId || '').trim() === only)) return undefined;
  return only;
}

/**
 * ใบวางบิลของแถวนี้
 * createdBillingNotes อาจไม่มี id เมื่อรหัสกลุ่มมี "." แล้ว Firestore มองเป็น path ซ้อน
 * แต่บิลต้นทางถูกผูก billingNoteId / เลขที่ไว้แล้ว
 */
export function billingRowResolvedNotes(row: BillingTableRow): BillingCreatedNotes | undefined {
  const run = row.createdNoteIds;
  const fromInvoices = unanimousBillingNoteId(row.includedInvoices);
  if (row.splitInvoiceGroupKey) {
    const main = run?.main || fromInvoices;
    return main ? { main, separate: {} } : undefined;
  }
  const main = run?.main || fromInvoices;
  const separate = run?.separate;
  if (!main && !Object.values(separate || {}).some(Boolean)) return undefined;
  return { main, separate };
}

/** สถานะแสดงผลแถว (หลัง explode) */
export function billingRowUiStatus(
  row: BillingTableRow
): "created" | "pending" | "empty" | "deferred" {
  if (row.isDeferredRow) return "deferred";

  const notes = billingRowResolvedNotes(row);

  if (row.splitInvoiceGroupKey) {
    if (notes?.main) return "created";
    return row.includedInvoices.length > 0 ? "pending" : "empty";
  }

  const needMain = row.includedInvoices.length > 0;
  const keys = row.splitSubgroupKeys || [];
  const sep = notes?.separate || {};
  const mainIssued = !!notes?.main;
  const deferredStillOpen = row.deferredInvoices.some((inv) => !String(inv.billingNoteId || '').trim());

  // ใบของแถวนี้ถูกออกแล้ว — แถวแยกที่ยังค้างมีสถานะของตัวเอง ไม่ควรกลบปุ่มดู/พิมพ์ของแถวนี้
  if (needMain && mainIssued && !deferredStillOpen) return 'created';
  if (needMain) return 'pending';

  if (row.deferredInvoices.length > 0) return 'pending';

  if (keys.length === 0) {
    const anyCreated = mainIssued || Object.values(sep).some(Boolean);
    return anyCreated ? 'created' : 'empty';
  }
  if (keys.some((k) => !sep[k])) return 'pending';
  return 'created';
}

/** ล็อกรวมกลุ่ม / เลือกแถว — เฉพาะแถวที่สร้างใบวางบิลครบแล้ว */
export function billingRowIsMergeLocked(row: BillingTableRow): boolean {
  return billingRowUiStatus(row) === "created";
}

/** เลือกแถวเพื่อรวมกลุ่มได้ (รอดำเนินการ / ไม่มีรายการในแถวแต่ยังไม่ปิดงาน) */
export function billingRowIsMergeSelectable(row: BillingTableRow): boolean {
  if (row.isDeferredRow) return false;
  const st = billingRowUiStatus(row);
  return st === "pending" || st === "empty";
}

/** แก้ไขการรวบรวม/แยกบิลได้เมื่อ bucket ยังมีแถวที่ไม่ปิดงาน */
export function billingRowCanEditGrouping(
  row: BillingTableRow,
  allRows: BillingTableRow[]
): boolean {
  const bucket = billingTargetBucket(row);
  return allRows
    .filter((r) => billingTargetBucket(r) === bucket)
    .some((r) => billingRowUiStatus(r) !== "created");
}

/** รวบรวมบิลทั้งหมดใน bucket (รวมแถวแยก) สำหรับ dialog แก้ไข */
export function billingRowCollectBucketInvoices(
  bucketId: string,
  rows: BillingTableRow[]
): Document[] {
  const m = new Map<string, Document>();
  for (const row of rows) {
    if (billingTargetBucket(row) !== bucketId) continue;
    for (const inv of row.includedInvoices) m.set(inv.id, inv);
    for (const inv of row.deferredInvoices) m.set(inv.id, inv);
    for (const group of Object.values(row.separateGroups)) {
      for (const inv of group) m.set(inv.id, inv);
    }
  }
  return Array.from(m.values()).sort((a, b) =>
    String(a.docDate || "").localeCompare(String(b.docDate || ""))
  );
}

/** เลื่อนเดือน YYYY-MM */
export function shiftBillingMonthId(monthId: string, deltaMonths: number): string {
  const [ys, ms] = monthId.split("-");
  const y = Number(ys);
  const m = Number(ms);
  if (!y || !m) return monthId;
  const d = new Date(y, m - 1 + deltaMonths, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/** บิลที่ถูกเลื่อนออกจากเดือนนี้ — ยังแสดงในเดือนต้นทางเป็น “เลื่อน” ไม่ใส่ใบวางบิล */
export function isInvoiceDeferredInMonth(
  inv: Document,
  monthId: string,
  billingRun?: Pick<BillingRun, "deferredInvoices"> | null
): boolean {
  if (billingRun?.deferredInvoices?.[inv.id]) return true;
  if (!monthId) return false;
  const until = String(inv.billingDeferUntilMonth || "").trim();
  return Boolean(until && until > monthId);
}

/** บิลที่จะใส่ในใบวางบิลเมื่อกดสร้าง — รวมทุกใบใน bucket (หลังรวมกลุ่ม) ไม่รวมบิลที่เลื่อน */
export function billingInvoicesForNoteCreate(
  targetRow: BillingTableRow,
  allRows: BillingTableRow[],
  billingRun?: Pick<BillingRun, 'deferredInvoices' | 'separateInvoiceGroups'> | null,
  monthId?: string
): Document[] {
  const separate = billingRun?.separateInvoiceGroups || {};
  const skipDeferred = (inv: Document) => isInvoiceDeferredInMonth(inv, monthId || "", billingRun);

  if (targetRow.splitInvoiceGroupKey) {
    return targetRow.includedInvoices.filter((inv) => !skipDeferred(inv));
  }

  const bucket = billingTargetBucket(targetRow);
  return billingRowCollectBucketInvoices(bucket, allRows).filter(
    (inv) => !skipDeferred(inv) && !separate[inv.id]
  );
}

/** ล้าง separateInvoiceGroups ของทุกบิลใน bucket ที่เลือก (หลังรวมกลุ่มให้เหลือแถวเดียว) */
export function billingClearSeparateForBuckets(
  separate: Record<string, string>,
  bucketIds: string[],
  rows: BillingTableRow[]
): Record<string, string> {
  const next = { ...separate };
  for (const bucketId of bucketIds) {
    for (const inv of billingRowCollectBucketInvoices(bucketId, rows)) {
      delete next[inv.id];
    }
  }
  return next;
}

/** แถวนี้กดสร้างใบวางบิลได้หรือไม่ */
export function billingRowCanCreateNote(row: BillingTableRow): boolean {
  if (row.isDeferredRow) return false;
  const status = billingRowUiStatus(row);
  if (status !== "pending") return false;
  if (row.splitInvoiceGroupKey) {
    return row.includedInvoices.length > 0;
  }
  if (row.includedInvoices.length > 0) return true;
  return false;
}

/**
 * รายการพรีวิวใบวางบิลต่อแถว — แถวแยกชื่อเห็นแค่ใบของแถวนั้น
 * (ไม่ใช้ parent snapshot ที่รวมทุกใบแยกในบัคเก็ต)
 */
export function billingRowPreviewItems(row: BillingTableRow): { docId: string; label: string }[] {
  const notes = billingRowResolvedNotes(row);
  const items: { docId: string; label: string }[] = [];
  const push = (docId?: string, label?: string) => {
    const id = (docId || '').trim();
    if (!id || items.some((item) => item.docId === id)) return;
    items.push({ docId: id, label: label || 'พรีวิว' });
  };

  if (row.splitInvoiceGroupKey) {
    push(notes?.main, 'พรีวิว');
    for (const id of billingNoteIdsOnInvoices(row.includedInvoices)) push(id, 'พรีวิว');
    return items;
  }

  push(notes?.main, 'พรีวิว (ใบหลัก)');
  for (const id of billingNoteIdsOnInvoices([...row.includedInvoices, ...row.deferredInvoices])) {
    push(id, 'พรีวิว');
  }
  return items;
}

/** เลขที่ใบวางบิลของแถว — จาก map ที่โหลดแล้ว หรือจากบิลต้นทาง */
export function billingRowNoteNumbers(
  row: BillingTableRow,
  noteNoByDocId?: Record<string, string>
): string[] {
  const nos: string[] = [];
  const push = (v?: string | null) => {
    const t = (v || "").trim();
    if (t && !nos.includes(t)) nos.push(t);
  };

  const notes = billingRowResolvedNotes(row);
  if (notes?.main) push(noteNoByDocId?.[notes.main]);

  if (nos.length === 0) {
    for (const inv of row.includedInvoices) push(inv.billingNoteNo);
  }

  return nos;
}

export function billingTargetBucket(row: BillingTableRow): string {
  return row.billingTargetBucketId ?? row.customer.id;
}

/** ลูกค้าจากแถว batch เมื่อไม่มีใน collection customers */
export function billingRowFallbackCustomer(row: BillingTableRow): Customer | null {
  const bucketId = billingTargetBucket(row);
  const base =
    row.includedInvoices.length > 0
      ? customerForBillingNoteDocument(row.includedInvoices, row.customer)
      : row.customer;
  if (!base?.name && !base?.taxName) return null;
  return { ...base, id: bucketId } as Customer;
}

/** จับคู่แถวเดียวกัน (รวมแถวแยกเล่ม) สำหรับลบ/อัปเดต UI */
export function billingRowMatchesTarget(
  row: BillingTableRow,
  target: Pick<BillingTableRow, "customer" | "splitInvoiceGroupKey" | "billingTargetBucketId">
): boolean {
  const targetBucket = target.billingTargetBucketId ?? target.customer.id;
  const rowBucket = billingTargetBucket(row);
  const targetSplit = target.splitInvoiceGroupKey ?? "";
  const rowSplit = row.splitInvoiceGroupKey ?? "";
  return targetBucket === rowBucket && targetSplit === rowSplit;
}

function isClosedBillingSource(inv: Document): boolean {
  return ["PAID", "CANCELLED", "REJECTED"].includes(inv.status);
}

async function billingNoteActuallyIncludesInvoice(db: Firestore, inv: Document): Promise<boolean> {
  const noteId = String(inv.billingNoteId || "").trim();
  if (!noteId) return false;
  try {
    const snap = await getDoc(doc(db, "documents", noteId));
    if (!snap.exists()) return false;
    const data = snap.data() as Document;
    if (data.status === "CANCELLED") return false;
    return (data.invoiceIds || []).map(String).includes(inv.id);
  } catch {
    return false;
  }
}

function canRollInDeferredInvoice(inv: Document, monthId: string, fromPreviousRun = false): boolean {
  if (isClosedBillingSource(inv)) return false;
  const until = String(inv.billingDeferUntilMonth || "").trim();
  if (until && until > monthId) return false;
  if (fromPreviousRun) return true;
  return isUnpaidBillingCandidate(inv) || Boolean(until);
}

/** บิลที่ถูกเลื่อนมาวางเดือน monthId — จากฟิลด์เอกสาร + รันเดือนก่อน (กรณีฟิลด์ไม่ถูกเขียน) */
export async function fetchDeferredRollInDocuments(db: Firestore, monthId: string): Promise<Document[]> {
  const byId = new Map<string, Document>();

  const addIfEligible = async (inv: Document, fromPreviousRun: boolean) => {
    if (byId.has(inv.id)) return;
    if (!canRollInDeferredInvoice(inv, monthId, fromPreviousRun)) return;
    if (await billingNoteActuallyIncludesInvoice(db, inv)) return;
    const staleNote = String(inv.billingNoteId || "").trim();
    byId.set(
      inv.id,
      staleNote
        ? ({ ...inv, billingNoteId: undefined, billingNoteNo: undefined } as Document)
        : inv
    );
  };

  try {
    const q = query(collection(db, "documents"), where("billingDeferUntilMonth", "==", monthId));
    const snap = await getDocs(q);
    for (const d of snap.docs) {
      await addIfEligible({ id: d.id, ...d.data() } as Document, true);
    }
  } catch {
    /* query อาจพลาดได้ — ยังดึงจากรันเดือนก่อน */
  }

  const prevMonthId = shiftBillingMonthId(monthId, -1);
  try {
    const prevSnap = await getDoc(doc(db, "billingRuns", prevMonthId));
    if (prevSnap.exists()) {
      const prev = prevSnap.data() as BillingRun;
      const ids = Object.entries(prev.deferredInvoices || {})
        .filter(([, flagged]) => flagged)
        .map(([id]) => id);
      await Promise.all(
        ids.map(async (id) => {
          const d = await getDoc(doc(db, "documents", id));
          if (!d.exists()) return;
          await addIfEligible({ id: d.id, ...d.data() } as Document, true);
        })
      );
    }
  } catch {
    /* ignore missing previous run */
  }

  return Array.from(byId.values());
}

export async function fetchBillingNoteInvoiceMap(
  db: Firestore,
  noteIds: Iterable<string>
): Promise<{ noteNoById: Record<string, string>; noteInvoiceIds: Record<string, string[]> }> {
  const noteNoById: Record<string, string> = {};
  const noteInvoiceIds: Record<string, string[]> = {};
  await Promise.all(
    Array.from(new Set(Array.from(noteIds).map((id) => id.trim()).filter(Boolean))).map(async (id) => {
      try {
        const snap = await getDoc(doc(db, "documents", id));
        if (!snap.exists()) return;
        const data = snap.data() as Document;
        const no = String(data.docNo || "").trim();
        if (no) noteNoById[id] = no;
        noteInvoiceIds[id] = (data.invoiceIds || []).map(String);
      } catch {
        /* ignore missing note */
      }
    })
  );
  return { noteNoById, noteInvoiceIds };
}

/**
 * เดือนต้นทางต้องยังโชว์บิลที่เลื่อน (นับ “บิลที่เลื่อนไป”)
 * ห้ามตัดออกจากลิสต์ — ใช้ isInvoiceDeferredInMonth ตอนแยกแถว
 */
export function excludeInvoicesDeferredToFutureMonth(
  invoices: Document[],
  _monthId: string
): Document[] {
  return invoices;
}

/** เติม billingDeferUntilMonth ให้บิลที่เลื่อนในรัน แต่เอกสารยังไม่มีฟิลด์ */
export async function healBillingDeferUntilMonth(
  db: Firestore,
  args: {
    monthId: string;
    invoices: Document[];
    billingRun?: Pick<BillingRun, "deferredInvoices"> | null;
  }
): Promise<Document[]> {
  const nextMonthId = shiftBillingMonthId(args.monthId, 1);
  const updates: { id: string; until: string; clearStaleNote: boolean }[] = [];

  const nextDocs = args.invoices.map((inv) => {
    const markedHere = Boolean(args.billingRun?.deferredInvoices?.[inv.id]);
    const until = String(inv.billingDeferUntilMonth || "").trim();
    const docMonth = String(inv.docDate || "").slice(0, 7);
    const rolledIn = Boolean(docMonth && docMonth < args.monthId);
    if (markedHere && (!until || until <= args.monthId)) {
      updates.push({ id: inv.id, until: nextMonthId, clearStaleNote: false });
      return { ...inv, billingDeferUntilMonth: nextMonthId };
    }
    if (rolledIn) {
      const needUntil = !until || until < args.monthId;
      const needClearNote = Boolean(String(inv.billingNoteId || "").trim());
      if (needUntil || needClearNote) {
        updates.push({
          id: inv.id,
          until: until && until >= args.monthId ? until : args.monthId,
          clearStaleNote: needClearNote,
        });
      }
      return {
        ...inv,
        billingDeferUntilMonth: until && until >= args.monthId ? until : args.monthId,
        billingNoteId: undefined,
        billingNoteNo: undefined,
      };
    }
    return inv;
  });

  if (updates.length === 0) return nextDocs;
  try {
    const batch = writeBatch(db);
    for (const u of updates) {
      const patch: Record<string, unknown> = {
        billingDeferUntilMonth: u.until,
        updatedAt: serverTimestamp(),
      };
      if (u.clearStaleNote) {
        patch.billingNoteId = deleteField();
        patch.billingNoteNo = deleteField();
      }
      batch.update(doc(db, "documents", u.id), patch);
    }
    await batch.commit();
  } catch {
    /* อ่านรอบนี้ยังใช้ค่าในหน่วยความจำได้ */
  }
  return nextDocs;
}

/** บิลเครดิตที่ยังไม่ชำระในเดือนนี้ + บิลที่เลื่อนมาจากเดือนก่อน */
export async function loadUnpaidBillingInvoicesForMonth(
  db: Firestore,
  monthId: string,
  dateStart: string,
  dateEnd: string,
  billingRun?: Pick<BillingRun, "deferredInvoices"> | null
): Promise<Document[]> {
  const invoicesQuery = query(
    collection(db, "documents"),
    where("docDate", ">=", dateStart),
    where("docDate", "<=", dateEnd)
  );
  const invoicesSnap = await getDocs(invoicesQuery);
  const inMonthUnpaid = invoicesSnap.docs
    .map((d) => ({ id: d.id, ...d.data() } as Document))
    .filter(isUnpaidBillingCandidate);

  const rollIn = await fetchDeferredRollInDocuments(db, monthId);
  const byId = new Map<string, Document>();
  for (const inv of [...inMonthUnpaid, ...rollIn]) {
    if (!byId.has(inv.id)) byId.set(inv.id, inv);
  }
  return healBillingDeferUntilMonth(db, {
    monthId,
    invoices: Array.from(byId.values()),
    billingRun,
  });
}

/** บิลเครดิตที่ควรผูกลูกหนี้เมื่อออกใบวางบิล */
export function billingCreditDocNeedsAr(inv: Document): boolean {
  if (inv.arObligationId) return false;
  if (["PAID", "CANCELLED", "REJECTED", "DRAFT"].includes(inv.status)) return false;
  if (inv.docType === "TAX_INVOICE" || inv.docType === "DELIVERY_NOTE") {
    return inv.paymentTerms === "CREDIT";
  }
  if (inv.docType === "DEBIT_NOTE") return inv.paymentTerms !== "CASH";
  return false;
}

/** อัปเดตบิลต้นทางเมื่อสร้างใบวางบิล — ผูกเลขที่ + อนุมัติ/ตั้งลูกหนี้ถ้ายังรอบัญชี */
export function appendBillingNoteLinkToInvoiceBatch(
  batch: WriteBatch,
  db: Firestore,
  inv: Document,
  billingNoteId: string,
  billingNoteNo: string
): void {
  const updates: Record<string, unknown> = {
    billingNoteId,
    billingNoteNo,
    billingDeferUntilMonth: deleteField(),
    updatedAt: serverTimestamp(),
  };

  const creditSalesDoc =
    inv.docType === "TAX_INVOICE" ||
    inv.docType === "DELIVERY_NOTE" ||
    inv.docType === "DEBIT_NOTE";

  if (creditSalesDoc && inv.status === "PENDING_REVIEW") {
    updates.status = inv.docType === "DEBIT_NOTE" ? "UNPAID" : "APPROVED";
    updates.arStatus = "UNPAID";
    updates.paymentSummary = {
      paidTotal: 0,
      balance: inv.grandTotal || 0,
      paymentStatus: "UNPAID",
    };
  }

  if (billingCreditDocNeedsAr(inv)) {
    const arId = `AR_${inv.id}`;
    const customerName =
      inv.customerSnapshot?.name || inv.customerSnapshot?.taxName || "Unknown";
    updates.arObligationId = arId;
    batch.set(
      doc(db, "accountingObligations", arId),
      sanitizeForFirestore({
        id: arId,
        type: "AR",
        status: "UNPAID",
        sourceDocType: inv.docType,
        sourceDocId: inv.id,
        sourceDocNo: inv.docNo,
        amountTotal: inv.grandTotal || 0,
        amountPaid: 0,
        balance: inv.grandTotal || 0,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        customerId: inv.customerId || inv.customerSnapshot?.id || null,
        customerNameSnapshot: customerName,
        jobId: inv.jobId || null,
        dueDate: inv.dueDate || null,
        docDate: inv.docDate || null,
      }),
      { merge: true }
    );
  }

  batch.update(doc(db, "documents", inv.id), sanitizeForFirestore(updates));
}

/** บันทึก id ใบวางบิลลงรัน — ใช้ FieldPath เพื่อไม่ให้ "." ในรหัสกลุ่มกลายเป็น path ซ้อน */
export async function saveBillingRunCreatedNote(
  billingRunRef: DocumentReference,
  args: {
    monthId: string;
    bucketId: string;
    runExists: boolean;
    mainId?: string;
    separateKey?: string;
    separateId?: string;
    existingSeparate?: Record<string, string>;
  }
): Promise<void> {
  const { monthId, bucketId, runExists, mainId, separateKey, separateId, existingSeparate } = args;
  if (!runExists) {
    const separate = { ...(existingSeparate || {}) };
    if (separateKey && separateId) separate[separateKey] = separateId;
    await setDoc(
      billingRunRef,
      {
        monthId,
        createdBillingNotes: {
          [bucketId]: {
            ...(mainId ? { main: mainId } : {}),
            ...(Object.keys(separate).length > 0 ? { separate } : {}),
          },
        },
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );
    return;
  }
  if (separateKey && separateId) {
    await updateDoc(
      billingRunRef,
      fpBillingRunCreatedSeparate(bucketId, separateKey),
      separateId,
      'updatedAt',
      serverTimestamp()
    );
    return;
  }
  if (mainId) {
    await updateDoc(
      billingRunRef,
      fpBillingRunCreatedMain(bucketId),
      mainId,
      'updatedAt',
      serverTimestamp()
    );
  }
}

/** ใบวางบิลนี้มีเฉพาะบิลชุดนี้หรือไม่ */
export async function billingNoteMatchesInvoices(
  db: Firestore,
  noteId: string,
  invoiceIds: string[]
): Promise<boolean> {
  const snap = await getDoc(doc(db, "documents", noteId));
  if (!snap.exists()) return false;
  const linked = ((snap.data() as Document).invoiceIds || []).map((id) => String(id));
  if (linked.length !== invoiceIds.length) return false;
  const want = new Set(invoiceIds);
  return linked.every((id) => want.has(id));
}

/**
 * บิลที่ถูกผูกกับใบวางบิลซึ่งยังมีบิลอื่นอยู่ — ถอดออกจากใบเก่า
 * เพื่อให้ออกใบวางบิลของบิลนี้ใบเดียวได้
 */
export async function releaseInvoicesFromForeignBillingNote(
  db: Firestore,
  invoices: Document[]
): Promise<void> {
  const wanted = invoices.map((inv) => inv.id);
  const docNos = invoices.map((inv) => String(inv.docNo || "").trim()).filter(Boolean);
  const snaps = await Promise.all(wanted.map((id) => getDoc(doc(db, "documents", id))));
  const oldNoteIds = new Set<string>();
  snaps.forEach((snap) => {
    const id = String(snap.data()?.billingNoteId || "").trim();
    if (id) oldNoteIds.add(id);
  });

  for (const noteId of oldNoteIds) {
    if (await billingNoteMatchesInvoices(db, noteId, wanted)) continue;
    const noteRef = doc(db, "documents", noteId);
    const noteSnap = await getDoc(noteRef);
    if (!noteSnap.exists()) continue;
    const data = noteSnap.data() as Document;
    const remove = new Set(wanted);
    const invoiceIds = (data.invoiceIds || []).filter((id) => !remove.has(id));
    const items = (data.items || []).filter(
      (item) => !docNos.some((no) => String(item.description || "").includes(no))
    );
    const total = items.reduce((sum, item) => sum + (item.total || 0), 0);
    await updateDoc(
      noteRef,
      sanitizeForFirestore({
        invoiceIds,
        items,
        subtotal: total,
        net: total,
        grandTotal: total,
        vatAmount: 0,
        updatedAt: serverTimestamp(),
      })
    );
  }
}

/** ถอดลิงก์ใบวางบิลออกจากบิลต้นทาง — ใช้ตอนรีเซ็ตหรือยกเลิกใบวางบิล */
export async function clearBillingNoteLinksByIds(db: Firestore, invoiceIds: string[]): Promise<void> {
  const ids = invoiceIds.map((id) => id.trim()).filter(Boolean);
  for (let i = 0; i < ids.length; i += 400) {
    const slice = ids.slice(i, i + 400);
    const batch = writeBatch(db);
    for (const id of slice) {
      batch.update(doc(db, 'documents', id), {
        billingNoteId: deleteField(),
        billingNoteNo: deleteField(),
        updatedAt: serverTimestamp(),
      });
    }
    await batch.commit();
  }
}

export async function clearBillingNoteLinks(db: Firestore, invoices: Document[]): Promise<void> {
  const ids = invoices.filter((inv) => inv.billingNoteId || inv.billingNoteNo).map((inv) => inv.id);
  await clearBillingNoteLinksByIds(db, ids);
}
