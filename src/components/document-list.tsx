"use client";
import { firestoreIndexUrl } from "@/firebase/location";

import { useState, useEffect, useMemo, useDeferredValue, useRef } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { collection, onSnapshot, query, where, doc, updateDoc, serverTimestamp, orderBy, type OrderByDirection, limit, getDoc, deleteField, writeBatch } from "firebase/firestore";
import { fpBillingRunCreatedBucket } from "@/lib/billing-run-field-paths";
import { clearBillingNoteLinksByIds } from "@/lib/billing-note-batch-helpers";
import type { AccountingObligation } from "@/lib/types";
import { useFirebase } from "@/firebase";
import { useAuth } from "@/context/auth-context";
import { useToast } from "@/hooks/use-toast";

import { Card, CardContent, CardHeader, CardTitle, CardFooter } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Loader2, Search, AlertCircle, MoreHorizontal, XCircle, Trash2, Edit, Eye, ChevronLeft, ChevronRight, ExternalLink, RotateCcw, Hash, Filter, Receipt, Send } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { safeFormat, APP_DATE_FORMAT } from '@/lib/date-utils';
import type { Document, DocType } from "@/lib/types";
import { docStatusLabel } from "@/lib/ui-labels";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { errorEmitter } from '@/firebase/error-emitter';
import { FirestorePermissionError } from '@/firebase/errors';
import { cn } from "@/lib/utils";
import { LIST_ROW_STANDARD_CLASS, LIST_ROW_TWO_LINE_CLASS } from "@/lib/list-row-density";
import { taxDocumentCustomerDisplayName } from "@/lib/customer-utils";
import {
  searchQuotationsByDocNo,
  isQuotationDocNoSearch,
  docNoMatchesQuotationSearch,
} from "@/lib/quotation-picker";
import { informCustomerOfJobQuotation } from "@/firebase/job-quotation-inform";
import { isLatestQuotationRevision } from "@/lib/quotation-revision";
import {
  taxInvoiceReceiptDisplayMeta,
  billingNoteDisplayMeta,
} from "@/lib/receipt-tax-invoice-link";
import { isDocumentAwaitingReceipt } from "@/lib/accounting-receipt-inbox";
import {
  cancelUnconfirmedReceipt,
  isReceiptPaymentConfirmed,
  reverseConfirmedReceipt,
} from "@/lib/reverse-confirmed-receipt";
import { documentAmountBeforeTax } from "@/lib/document-amounts";
import { compareDocNoDescending, canSendTaxInvoiceToAccountingReview, sendTaxInvoiceToAccountingReview } from "@/firebase/documents";

function cancelReceiptDialogDescription(doc: Document): string {
  if (isReceiptPaymentConfirmed(doc)) {
    return (
      "ยกเลิกใบเสร็จที่ยืนยันรับเงินแล้ว — ระบบจะบันทึกรายการตัดรายรับใน cashbook " +
      "(ไม่ลบรายการรับเดิม) คืนสถานะใบกำกับเป็นรอออกใบเสร็จใหม่ ใบกำกับภาษีไม่ถูกยกเลิก"
    );
  }
  return (
    "ยกเลิกเฉพาะใบเสร็จรับเงินนี้ — ใบกำกับภาษีหรือใบวางบิลที่อ้างอิงไม่ถูกยกเลิก " +
    "ระบบจะล้างสถานะ \"ตรวจสอบการรับเงินจากใบเสร็จ\" บนใบกำกับ เพื่อให้ออกใบเสร็จใหม่ได้"
  );
}

function cancelDialogDescription(doc: Document): string {
  if (doc.docType === "CREDIT_NOTE" || doc.docType === "DEBIT_NOTE") {
    return "ยกเลิกเฉพาะเอกสารนี้ — ไม่เปลี่ยนสถานะงาน (แก้ราคา/ยอดบิลไม่เกี่ยวกับสถานะงาน) คุณสามารถออกเอกสารใหม่แทนได้เมื่อต้องการ";
  }
  if (doc.docType === "RECEIPT") {
    return cancelReceiptDialogDescription(doc);
  }
  if (doc.docType === "TAX_INVOICE" || doc.docType === "DELIVERY_NOTE") {
    return (
      'ยกเลิกใบกำกับภาษี/ใบส่งของนี้ — ระบบจะย้อนสถานะงานที่เชื่อมไว้กลับเป็น "ทำเสร็จ" (DONE) ' +
      "เพื่อให้ออกเอกสารใหม่ได้ (ถ้างานยังไม่ปิด) — ไม่เกี่ยวกับใบเสร็จรับเงิน"
    );
  }
  if (doc.docType === "BILLING_NOTE") {
    return "ยกเลิกใบวางบิลนี้ — ใบกำกับภาษีที่รวมอยู่ไม่ถูกยกเลิก";
  }
  return (
    'ระบบจะยกเลิกเอกสารนี้ — หากเชื่อมกับงานซ่อม อาจย้อนสถานะงานกลับเป็น "ทำเสร็จ" (DONE) เพื่อให้ออกเอกสารใหม่ได้'
  );
}

function taxInvoiceReceiptNumberCell(docItem: Document) {
  const receiptNo = (docItem.receiptDocNo || "").trim();
  const receiptId = (docItem.receiptDocId || "").trim();
  if (!receiptNo && !receiptId) {
    return <span className="text-muted-foreground">—</span>;
  }
  if (receiptId) {
    return (
      <Link
        href={`/app/office/documents/${receiptId}`}
        className="font-mono text-xs font-bold text-primary hover:underline"
      >
        {receiptNo || "เปิดใบเสร็จ"}
      </Link>
    );
  }
  return <span className="font-mono text-xs">{receiptNo}</span>;
}

function deleteDialogDescription(doc: Document): string {
  if (doc.docType === "CREDIT_NOTE" || doc.docType === "DEBIT_NOTE") {
    return "ลบเอกสารนี้อย่างถาวร — ไม่เปลี่ยนสถานะงาน";
  }
  if (doc.docType === "RECEIPT") {
    if (isReceiptPaymentConfirmed(doc)) {
      return (
        "ไม่สามารถลบใบเสร็จที่ยืนยันรับเงินแล้ว — ให้ใช้ \"ยกเลิก\" เพื่อตัดรายรับใน cashbook แทน " +
        "(ระบบเก็บประวัติใบเสร็จและรายการรับเดิมไว้)"
      );
    }
    return (
      "ลบใบเสร็จรับเงินนี้อย่างถาวร — ใบกำกับภาษีที่อ้างอิงไม่ถูกลบ " +
      "ระบบจะล้างสถานะ \"ตรวจสอบการรับเงินจากใบเสร็จ\" บนใบกำกับ เพื่อให้ออกใบเสร็จใหม่ได้"
    );
  }
  return 'ต้องการลบเอกสารนี้อย่างถาวรใช่หรือไม่? การลบจะล้างลิงก์ในจ๊อบและย้อนสถานะจ๊อบกลับเป็น "ทำเสร็จ" ให้ทันทีค่ะ';
}

interface DocumentListProps {
  docType: DocType;
  limit?: number;
  orderByField?: string;
  orderByDirection?: OrderByDirection;
  baseContext?: 'office' | 'accounting';
}

const MONTH_SCOPED_DOC_TYPES: DocType[] = [
  "TAX_INVOICE",
  "DELIVERY_NOTE",
  "RECEIPT",
  "BILLING_NOTE",
  "CREDIT_NOTE",
  "DEBIT_NOTE",
  "WITHHOLDING_TAX",
];
const RECENT_ALL_MONTHS_LIMIT_INITIAL = 200;
const RECENT_ALL_MONTHS_LIMIT_MAX = 800;

function currentYearMonth(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

/** ตัวเลือกเดือนในตัวกรอง — ไม่ต้องโหลดเอกสารทั้งคลังมาสร้างรายการ */
function rollingYearMonths(count = 36): string[] {
  const months: string[] = [];
  const d = new Date();
  d.setDate(1);
  for (let i = 0; i < count; i++) {
    months.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
    d.setMonth(d.getMonth() - 1);
  }
  return months;
}

const THAI_MONTH_OPTIONS = [
  ["01", "มกราคม"],
  ["02", "กุมภาพันธ์"],
  ["03", "มีนาคม"],
  ["04", "เมษายน"],
  ["05", "พฤษภาคม"],
  ["06", "มิถุนายน"],
  ["07", "กรกฎาคม"],
  ["08", "สิงหาคม"],
  ["09", "กันยายน"],
  ["10", "ตุลาคม"],
  ["11", "พฤศจิกายน"],
  ["12", "ธันวาคม"],
] as const;

function quotationYearChoices(count = 12): string[] {
  const year = new Date().getFullYear();
  return Array.from({ length: count }, (_, i) => String(year - i));
}

type QuotationDateScope =
  | { mode: "recent" }
  | { mode: "range"; start: string; end: string }
  | { mode: "ranges"; ranges: { start: string; end: string }[] };

/** ใบเสนอราคา: ช่วงวันที่ที่จะดึงจาก Firestore — ทุกปี+ทุกเดือนจึงกลับไปโหลดชุดล่าสุดแบบจำกัดจำนวน */
function quotationDateScope(year: string, month: string): QuotationDateScope {
  if (year === "ALL" && month === "ALL") return { mode: "recent" };
  if (year === "ALL") {
    return {
      mode: "ranges",
      ranges: quotationYearChoices().map((y) => documentMonthBounds(`${y}-${month}`)),
    };
  }
  if (month === "ALL") return { mode: "range", start: `${year}-01-01`, end: `${year}-12-31` };
  return { mode: "range", ...documentMonthBounds(`${year}-${month}`) };
}

/** docDate เป็น YYYY-MM-DD — คืนวันแรก/วันสุดท้ายของเดือน YYYY-MM */
function documentMonthBounds(yyyyMm: string): { start: string; end: string } {
  const [yStr, mStr] = yyyyMm.split("-");
  const y = Number(yStr);
  const m = Number(mStr);
  if (!y || !m || m < 1 || m > 12) {
    return { start: `${yyyyMm}-01`, end: `${yyyyMm}-31` };
  }
  const lastDay = new Date(y, m, 0).getDate();
  return {
    start: `${yyyyMm}-01`,
    end: `${yyyyMm}-${String(lastDay).padStart(2, "0")}`,
  };
}

const getDocDisplayStatus = (doc: Document): { key: string; label: string; description: string; variant: "default" | "secondary" | "destructive" | "outline" } => {
    const receiptMeta = taxInvoiceReceiptDisplayMeta(doc);
    if (receiptMeta) return receiptMeta;

    const billingMeta = billingNoteDisplayMeta(doc);
    if (billingMeta) return billingMeta;

    if (doc.docType === "RECEIPT") {
      if (doc.status === "CANCELLED") {
        return {
          key: "CANCELLED",
          label: "ยกเลิก",
          description: "ใบเสร็จนี้ถูกยกเลิกแล้ว",
          variant: "destructive",
        };
      }
      if (isReceiptPaymentConfirmed(doc) || doc.receiptStatus === "CONFIRMED" || doc.status === "CONFIRMED") {
        return {
          key: "CONFIRMED",
          label: "รับเงินเรียบร้อย",
          description: "ยืนยันรับเงินเข้าบัญชีแล้ว",
          variant: "default",
        };
      }
      return {
        key: "ISSUED",
        label: "รอตรวจสอบเงินจริง",
        description: "ออกใบเสร็จแล้ว — รอยืนยันเงินเข้าบัญชีจริง",
        variant: "secondary",
      };
    }

    const statusKey = String(doc.status ?? "").toUpperCase();
    const label = docStatusLabel(doc.status, doc.docType);

    let description = "สถานะเอกสารปกติ";
    switch(statusKey) {
        case "DRAFT":
            description =
                doc.docType === "DELIVERY_NOTE"
                    ? "ฉบับร่างดูภายในได้อย่างเดียว — ยังพิมพ์หรือส่งบัญชีไม่ได้ จนกว่าจะบันทึกฉบับจริง"
                    : "ออฟฟิศกำลังจัดทำ ยังไม่ได้ส่งให้บัญชีตรวจสอบ";
            break;
        case "FINAL":
            description =
                doc.docType === "QUOTATION"
                    ? "ราคาฉบับจริง — พร้อมแจ้งลูกค้า / รอดำเนินการต่อ"
                    : doc.docType === "TAX_INVOICE" || doc.docType === "DELIVERY_NOTE"
                      ? "ออกฉบับจริงแล้ว — พิมพ์ได้ และยังไม่ได้ส่งฝ่ายบัญชีตรวจสอบ"
                      : "สถานะเอกสาร";
            break;
        case "PENDING_REVIEW": description = "ส่งเรื่องให้ฝ่ายบัญชีตรวจสอบแล้ว"; break;
        case "REJECTED": description = "ฝ่ายบัญชีพบจุดที่ต้องแก้ไขและส่งกลับมาให้ออฟฟิศ"; break;
        case "APPROVED":
            description =
                doc.docType === "CREDIT_NOTE"
                    ? "ฝ่ายบัญชีตรวจสอบและหักยอดลูกหนี้แล้ว"
                    : "ฝ่ายบัญชีตรวจสอบข้อมูลเบื้องต้นถูกต้องแล้ว (รอออกใบเสร็จ)";
            break;
        case "PAID": description = "บันทึกรับเงินเข้าสมุดบัญชีเรียบร้อยแล้ว"; break;
        case "CANCELLED": description = "เอกสารนี้ถูกยกเลิกการใช้งานแล้ว"; break;
        case "UNPAID": description = "เป็นรายการขายเชื่อ ยอดเงินยังคงค้างชำระในระบบ"; break;
        case "PARTIAL": description = "ได้รับเงินมาบางส่วนแล้ว ยอดที่เหลือยังค้างชำระ"; break;
        case "OFFERED": description = doc.docType === 'QUOTATION' ? "นำเสนอราคาให้ลูกค้าแล้ว" : "สถานะเอกสารปกติ"; break;
    }

    if (doc.docType === 'QUOTATION' && statusKey === 'OFFERED') {
        return { key: "OFFERED", label, description, variant: "secondary" };
    }

    if (doc.docType === "QUOTATION" && statusKey === "FINAL") {
        return { key: "FINAL", label, description, variant: "secondary" };
    }

    if ((doc.docType === "TAX_INVOICE" || doc.docType === "DELIVERY_NOTE") && statusKey === "FINAL") {
        return { key: "FINAL", label, description, variant: "secondary" };
    }

    if (doc.docType === 'DELIVERY_NOTE' && statusKey === 'APPROVED') {
        description = "ใบส่งของรอฝ่ายบัญชียืนยันรับเงินเพื่อปิดงาน";
    }

    if (doc.docType === 'CREDIT_NOTE' && statusKey === 'APPROVED') {
        return { key: "APPROVED", label, description, variant: "default" };
    }

    if (statusKey === "CANCELLED") return { key: "CANCELLED", label, description, variant: "destructive" };
    if (statusKey === "PAID") return { key: "PAID", label, description, variant: "default" };
    if (statusKey === "REJECTED") return { key: "REJECTED", label, description, variant: "destructive" };
    if (statusKey === "PENDING_REVIEW" || (doc.docType === 'DELIVERY_NOTE' && statusKey === 'APPROVED')) return { key: "PENDING_REVIEW", label, description, variant: "secondary" };
    if (statusKey === "DRAFT") return { key: "DRAFT", label, description, variant: "outline" };

    return { key: statusKey, label, description, variant: "outline" };
};

export function DocumentList({ 
  docType,
  limit: limitProp = 10,
  orderByField = 'docNo',
  orderByDirection = 'desc',
  baseContext = 'office'
}: DocumentListProps) {
  const { db } = useFirebase();
  const { toast } = useToast();
  const router = useRouter();
  const { profile } = useAuth();

  const [allDocuments, setAllDocuments] = useState<Document[]>([]);
  const [monthScopedDocuments, setMonthScopedDocuments] = useState<Document[]>([]);
  const [loading, setLoading] = useState(true);
  const [monthScopedLoading, setMonthScopedLoading] = useState(true);
  const usesMonthScopedLoad = MONTH_SCOPED_DOC_TYPES.includes(docType);
  const [searchTerm, setSearchTerm] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [prefixFilter, setPrefixFilter] = useState("ALL");
  const [monthFilter, setMonthFilter] = useState(() =>
    usesMonthScopedLoad ? currentYearMonth() : "ALL"
  );
  const [quotationYear, setQuotationYear] = useState(() => String(new Date().getFullYear()));
  const [quotationMonth, setQuotationMonth] = useState(() => String(new Date().getMonth() + 1).padStart(2, "0"));
  const [quotationScopedDocuments, setQuotationScopedDocuments] = useState<Document[]>([]);
  const [quotationScopedLoading, setQuotationScopedLoading] = useState(docType === "QUOTATION");
  const [indexErrorUrl, setIndexErrorUrl] = useState<string | null>(null);
  
  const [docToAction, setDocToAction] = useState<Document | null>(null);
  const [isCancelAlertOpen, setIsCancelAlertOpen] = useState(false);
  const [isDeleteAlertOpen, setIsDeleteAlertOpen] = useState(false);
  const [isRevertAlertOpen, setIsRevertAlertOpen] = useState(false);
  const [isSendReviewAlertOpen, setIsSendReviewAlertOpen] = useState(false);
  const [isActionLoading, setIsActionLoading] = useState(false);
  
  const [currentPage, setCurrentPage] = useState(0);

  /** ใบเสนอราคา: โหลดเป็นชุดเล็กก่อน (เรียงตามแก้ไขล่าสุด) เพื่อลดเวลาเปิดหน้า — กดโหลดเพิ่มได้ */
  const [quotationFetchLimit, setQuotationFetchLimit] = useState(500);
  const [recentFetchLimit, setRecentFetchLimit] = useState(RECENT_ALL_MONTHS_LIMIT_INITIAL);
  const [quotationSearchDocuments, setQuotationSearchDocuments] = useState<Document[]>([]);
  const [quotationSearchLoading, setQuotationSearchLoading] = useState(false);
  const deferredSearchTerm = useDeferredValue(searchTerm.trim());
  const listFirstLoadRef = useRef(true);

  const [billingReceiptOpen, setBillingReceiptOpen] = useState(false);
  const [billingReceiptSource, setBillingReceiptSource] = useState<Document | null>(null);
  const [billingLines, setBillingLines] = useState<{ id: string; docNo: string; balance: number }[]>([]);
  const [billingPickLoading, setBillingPickLoading] = useState(false);
  const [billingSelected, setBillingSelected] = useState<Record<string, boolean>>({});

  const isUserAdmin = profile?.role === 'ADMIN' || profile?.role === 'MANAGER';
  const hideSummaryForOfficeStaff = baseContext === "office" && profile?.department === "OFFICE" && !isUserAdmin;

  const canManageDocs = (isUserAdmin || profile?.department === 'OFFICE' || profile?.department === 'MANAGEMENT') && 
                        profile?.department !== 'PURCHASING';

  const canMarkQuotationOffered = (status: string | undefined) =>
    String(status ?? "").toUpperCase() === "FINAL";

  const confirmSendTaxInvoiceReview = async () => {
    if (!db || !docToAction) return;
    setIsActionLoading(true);
    try {
      await sendTaxInvoiceToAccountingReview(db, docToAction.id);
      toast({ title: "ส่งให้บัญชีตรวจสอบแล้ว", description: docToAction.docNo });
    } catch (e: unknown) {
      toast({
        variant: "destructive",
        title: "ส่งไม่สำเร็จ",
        description: e instanceof Error ? e.message : "ส่งให้บัญชีไม่สำเร็จ",
      });
    } finally {
      setIsActionLoading(false);
      setIsSendReviewAlertOpen(false);
      setDocToAction(null);
    }
  };

  const handleMarkQuotationOffered = async (d: Document) => {
    if (!canMarkQuotationOffered(d.status)) return;
    if (!db || !profile) return;
    try {
      if (d.jobId) {
        await informCustomerOfJobQuotation(db, {
          jobId: d.jobId,
          quotationDocId: d.id,
          actorName: profile.displayName,
          actorUid: profile.uid,
          activityText: `ใบเสนอราคา ${d.docNo} — แจ้ง/เสนอราคาลูกค้าแล้ว — สถานะเป็นรอลูกค้าอนุมัติ`,
        });
      } else {
        await updateDoc(doc(db, "documents", d.id), { status: "OFFERED", updatedAt: serverTimestamp() });
      }
      toast({ title: "อัปเดตสถานะแล้ว", description: "งานเปลี่ยนเป็นรอลูกค้าอนุมัติแล้ว" });
    } catch (e: any) {
      toast({ variant: "destructive", title: "ไม่สำเร็จ", description: e.message });
    }
  };

  const quotationDocNoSearchActive =
    docType === "QUOTATION" &&
    deferredSearchTerm.length >= 2 &&
    isQuotationDocNoSearch(deferredSearchTerm);

  const quotationScope = useMemo(
    () => (docType === "QUOTATION" ? quotationDateScope(quotationYear, quotationMonth) : { mode: "recent" as const }),
    [docType, quotationYear, quotationMonth]
  );

  const listDocuments = useMemo(() => {
    if (usesMonthScopedLoad && monthFilter !== "ALL") return monthScopedDocuments;
    if (quotationDocNoSearchActive) return quotationSearchDocuments;
    if (docType === "QUOTATION" && quotationScope.mode !== "recent") return quotationScopedDocuments;
    return allDocuments;
  }, [
    usesMonthScopedLoad,
    monthFilter,
    monthScopedDocuments,
    allDocuments,
    quotationDocNoSearchActive,
    quotationSearchDocuments,
    docType,
    quotationScope.mode,
    quotationScopedDocuments,
  ]);

  const listLoading = quotationDocNoSearchActive
    ? quotationSearchLoading
    : docType === "QUOTATION" && quotationScope.mode !== "recent"
      ? quotationScopedLoading
      : usesMonthScopedLoad && monthFilter !== "ALL"
        ? monthScopedLoading
        : loading;

  const recentQuotationPrefixes = useMemo(() => {
    const prefixes = new Set<string>();
    allDocuments.forEach((docItem) => {
      const match = docItem.docNo.match(/^[A-Za-z]+/);
      if (match) prefixes.add(match[0]);
    });
    return Array.from(prefixes).sort();
  }, [allDocuments]);

  const uniqueStatuses = useMemo(() => {
    let base = ["ALL", "DRAFT", "PENDING_REVIEW", "REJECTED", "APPROVED", "UNPAID", "PARTIAL", "PAID", "CANCELLED"];
    if (docType === 'QUOTATION') {
      const i = base.indexOf("DRAFT");
      if (i >= 0 && !base.includes("FINAL")) {
        base = [...base.slice(0, i + 1), "FINAL", ...base.slice(i + 1)];
      }
      const j = base.indexOf("FINAL");
      if (j >= 0 && !base.includes("OFFERED")) {
        base = [...base.slice(0, j + 1), "OFFERED", ...base.slice(j + 1)];
      }
    }
    if (docType === "DELIVERY_NOTE") {
      const i = base.indexOf("DRAFT");
      if (i >= 0 && !base.includes("FINAL")) {
        base = [...base.slice(0, i + 1), "FINAL", ...base.slice(i + 1)];
      }
      return base.filter((s) => s !== "APPROVED");
    }
    if (docType === "TAX_INVOICE" || docType === "DEBIT_NOTE") {
      const available = new Set(listDocuments.map((d) => getDocDisplayStatus(d).key));
      const ordered = ["ALL", "DRAFT", "FINAL", "PENDING_REVIEW", "REJECTED", "APPROVED", "RECEIPT_ISSUED", "UNPAID", "PARTIAL", "PAID", "CANCELLED"]
        .filter((s) => s === "ALL" || available.has(s));
      const extra = Array.from(available).filter((s) => !ordered.includes(s)).sort();
      return [...ordered, ...extra];
    }
    if (docType === "BILLING_NOTE") {
      const available = new Set(listDocuments.map((d) => getDocDisplayStatus(d).key));
      const ordered = ["ALL", "ISSUED", "RECEIPT_ISSUED", "PARTIAL", "PAID", "CANCELLED"]
        .filter((s) => s === "ALL" || available.has(s));
      const extra = Array.from(available).filter((s) => !ordered.includes(s)).sort();
      return [...ordered, ...extra];
    }
    if (docType === "RECEIPT") {
      const available = new Set(listDocuments.map((d) => getDocDisplayStatus(d).key));
      const ordered = ["ALL", "ISSUED", "CONFIRMED", "CANCELLED", "DRAFT"]
        .filter((s) => s === "ALL" || available.has(s));
      const extra = Array.from(available).filter((s) => !ordered.includes(s)).sort();
      return [...ordered, ...extra];
    }
    if (docType === "WITHHOLDING_TAX") {
      const available = new Set(listDocuments.map((d) => getDocDisplayStatus(d).key));
      const ordered = ["ALL", "ISSUED", "DRAFT", "CANCELLED"].filter((s) => s === "ALL" || available.has(s));
      const extra = Array.from(available).filter((s) => !ordered.includes(s)).sort();
      return [...ordered, ...extra.filter((s) => s !== "ALL")];
    }
    return base;
  }, [docType, listDocuments]);

  useEffect(() => {
    if (!uniqueStatuses.includes(statusFilter)) {
      setStatusFilter("ALL");
    }
  }, [uniqueStatuses, statusFilter]);

  const availablePrefixes = useMemo(() => {
    const prefixes = new Set<string>();
    listDocuments.forEach(doc => {
      const match = doc.docNo.match(/^[A-Za-z]+/);
      if (match) prefixes.add(match[0]);
    });
    return Array.from(prefixes).sort();
  }, [listDocuments]);

  const availableMonths = useMemo(() => {
    const months = new Set(rollingYearMonths(36));
    const addFrom = (docs: Document[]) => {
      docs.forEach((d) => {
        if (typeof d.docDate === "string" && d.docDate.length >= 7) {
          months.add(d.docDate.slice(0, 7));
        }
      });
    };
    addFrom(allDocuments);
    addFrom(monthScopedDocuments);
    if (monthFilter !== "ALL") months.add(monthFilter);
    return Array.from(months).sort((a, b) => b.localeCompare(a));
  }, [allDocuments, monthScopedDocuments, monthFilter]);

  /** รวมข้อความจากรายการอะไหล่เป็นสตริงเดียว — ค้นหาไม่ต้องวน items ทุกครั้ง */
  const lineItemSearchBlobByDocId = useMemo(() => {
    const m = new Map<string, string>();
    for (const d of listDocuments) {
      const items = d.items;
      if (!items?.length) {
        m.set(d.id, "");
        continue;
      }
      const parts: string[] = [];
      for (const line of items) {
        parts.push((line.description || "").toLowerCase());
        parts.push((line.code || "").toLowerCase());
      }
      m.set(d.id, parts.join("\0"));
    }
    return m;
  }, [listDocuments]);

  useEffect(() => {
    setQuotationFetchLimit(500);
    setQuotationSearchDocuments([]);
    setQuotationSearchLoading(false);
    listFirstLoadRef.current = true;
    setRecentFetchLimit(RECENT_ALL_MONTHS_LIMIT_INITIAL);
  }, [docType]);

  useEffect(() => {
    if (!db || docType !== "QUOTATION") {
      setQuotationSearchDocuments([]);
      setQuotationSearchLoading(false);
      return;
    }
    const term = deferredSearchTerm;
    if (term.length < 2 || !isQuotationDocNoSearch(term)) {
      setQuotationSearchDocuments([]);
      setQuotationSearchLoading(false);
      return;
    }
    let cancelled = false;
    setQuotationSearchLoading(true);
    void searchQuotationsByDocNo(db, {
      searchTerm: term,
      prefixFilter,
      knownPrefixes: recentQuotationPrefixes,
    })
      .then((docs) => {
        if (!cancelled) {
          setQuotationSearchDocuments(docs);
          setQuotationSearchLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setQuotationSearchDocuments([]);
          setQuotationSearchLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [db, docType, deferredSearchTerm, prefixFilter, recentQuotationPrefixes]);

  useEffect(() => {
    if (!db) return;
    if (docType === "QUOTATION" && quotationScope.mode !== "recent") {
      return;
    }
    if (usesMonthScopedLoad && monthFilter !== "ALL") {
      return;
    }
    const firestoreQuery =
      docType === "QUOTATION"
        ? query(
            collection(db, "documents"),
            where("docType", "==", "QUOTATION"),
            orderBy("docNo", "desc"),
            limit(quotationFetchLimit)
          )
        : usesMonthScopedLoad
          ? query(
              collection(db, "documents"),
              where("docType", "==", docType),
              orderBy("docDate", "desc"),
              limit(recentFetchLimit)
            )
          : query(
              collection(db, "documents"),
              where("docType", "==", docType),
              orderBy(orderByField, orderByDirection),
              limit(500)
            );

    if (listFirstLoadRef.current) {
      setLoading(true);
    }
    const unsubscribe = onSnapshot(
      firestoreQuery,
      (snapshot) => {
        setAllDocuments(snapshot.docs.map((d) => ({ id: d.id, ...d.data() } as Document)));
        setLoading(false);
        listFirstLoadRef.current = false;
      },
      (err) => {
        if (err.message?.includes("requires an index")) {
          const urlMatch = err.message.match(/https?:\/\/[^\s]+/);
          if (urlMatch) setIndexErrorUrl(firestoreIndexUrl(urlMatch[0]));
        } else if (err.code === "permission-denied") {
          errorEmitter.emit(
            "permission-error",
            new FirestorePermissionError({
              path: "documents",
              operation: "list",
            })
          );
        } else {
          toast({
            variant: "destructive",
            title: "เกิดข้อผิดพลาด",
            description: "ไม่สามารถโหลดรายการเอกสารได้",
          });
        }
        setLoading(false);
        listFirstLoadRef.current = false;
      }
    );
    return () => unsubscribe();
  }, [db, docType, orderByField, orderByDirection, quotationFetchLimit, recentFetchLimit, usesMonthScopedLoad, monthFilter, quotationScope.mode, toast]);

  useEffect(() => {
    if (!db || !usesMonthScopedLoad || monthFilter === "ALL") {
      setMonthScopedDocuments([]);
      setMonthScopedLoading(false);
      return;
    }
    const { start, end } = documentMonthBounds(monthFilter);
    setMonthScopedLoading(true);
    const monthQuery = query(
      collection(db, "documents"),
      where("docType", "==", docType),
      where("docDate", ">=", start),
      where("docDate", "<=", end),
      orderBy("docDate", "desc")
    );
    const unsubscribe = onSnapshot(
      monthQuery,
      (snapshot) => {
        setMonthScopedDocuments(snapshot.docs.map((d) => ({ id: d.id, ...d.data() } as Document)));
        setMonthScopedLoading(false);
      },
      (err) => {
        if (err.message?.includes("requires an index")) {
          const urlMatch = err.message.match(/https?:\/\/[^\s]+/);
          if (urlMatch) setIndexErrorUrl(firestoreIndexUrl(urlMatch[0]));
        } else {
          toast({
            variant: "destructive",
            title: "เกิดข้อผิดพลาด",
            description: "ไม่สามารถโหลดรายการตามเดือนที่เลือกได้",
          });
        }
        setMonthScopedDocuments([]);
        setMonthScopedLoading(false);
      }
    );
    return () => unsubscribe();
  }, [db, docType, monthFilter, usesMonthScopedLoad, toast]);

  useEffect(() => {
    if (!db || docType !== "QUOTATION" || quotationScope.mode === "recent") {
      setQuotationScopedDocuments([]);
      setQuotationScopedLoading(false);
      return;
    }
    const ranges = quotationScope.mode === "range" ? [quotationScope] : quotationScope.ranges;
    setQuotationScopedLoading(true);
    const buckets = new Map<number, Document[]>();
    const ready = new Set<number>();
    const unsubs = ranges.map((range, index) => {
      const monthQuery = query(
        collection(db, "documents"),
        where("docType", "==", "QUOTATION"),
        where("docDate", ">=", range.start),
        where("docDate", "<=", range.end),
        orderBy("docDate", "desc")
      );
      return onSnapshot(
        monthQuery,
        (snapshot) => {
          buckets.set(index, snapshot.docs.map((d) => ({ id: d.id, ...d.data() } as Document)));
          ready.add(index);
          const merged: Document[] = [];
          buckets.forEach((docs) => merged.push(...docs));
          setQuotationScopedDocuments(merged);
          if (ready.size === ranges.length) setQuotationScopedLoading(false);
        },
        (err) => {
          if (err.message?.includes("requires an index")) {
            const urlMatch = err.message.match(/https?:\/\/[^\s]+/);
            if (urlMatch) setIndexErrorUrl(firestoreIndexUrl(urlMatch[0]));
          } else {
            toast({
              variant: "destructive",
              title: "เกิดข้อผิดพลาด",
              description: "ไม่สามารถโหลดใบเสนอราคาตามปี/เดือนที่เลือกได้",
            });
          }
          setQuotationScopedDocuments([]);
          setQuotationScopedLoading(false);
        }
      );
    });
    return () => unsubs.forEach((unsubscribe) => unsubscribe());
  }, [db, docType, quotationScope, toast]);

  const processedDocuments = useMemo(() => {
    let filtered = [...listDocuments];
    if (prefixFilter !== "ALL") filtered = filtered.filter(doc => doc.docNo.startsWith(prefixFilter));
    if (monthFilter !== "ALL" && !usesMonthScopedLoad) {
      filtered = filtered.filter((doc) => (doc.docDate || "").startsWith(monthFilter));
    }
    if (statusFilter !== "ALL") filtered = filtered.filter(doc => getDocDisplayStatus(doc).key === statusFilter);
    const q = deferredSearchTerm.toLowerCase();
    if (q) {
      if (docType === "QUOTATION" && isQuotationDocNoSearch(deferredSearchTerm)) {
        filtered = filtered.filter((doc) =>
          docNoMatchesQuotationSearch(doc.docNo, deferredSearchTerm)
        );
      } else {
      const qCompact = q.replace(/\s|-/g, "");
      filtered = filtered.filter((doc) => {
        const snap = doc.customerSnapshot;
        const payeeName = (doc.payeeSnapshot?.name || doc.payeeSnapshot?.companyName || doc.receiverName || "").toLowerCase();
        const payeeTaxId = (doc.payeeSnapshot?.taxId || "").replace(/\s|-/g, "");
        const name = (snap?.name || "").toLowerCase();
        const taxName = (snap?.taxName || "").toLowerCase();
        const phone = (snap?.phone || "").replace(/\s|-/g, "");
        if (
          doc.docNo.toLowerCase().includes(q) ||
          (doc.receiptDocNo || "").toLowerCase().includes(q) ||
          name.includes(q) ||
          taxName.includes(q) ||
          payeeName.includes(q) ||
          (doc.sourcePurchaseDocNo || "").toLowerCase().includes(q) ||
          (snap?.phone || "").toLowerCase().includes(q) ||
          (qCompact.length > 0 && phone.includes(qCompact)) ||
          (qCompact.length > 0 && payeeTaxId.includes(qCompact))
        ) {
          return true;
        }

        const car = doc.carSnapshot;
        if (car) {
          const carHaystack = [
            car.licensePlate,
            car.registrationNumber,
            car.partNumber,
            car.brand,
            car.model,
            car.details,
          ]
            .filter(Boolean)
            .map((s) => String(s).toLowerCase())
            .join(" ");
          if (carHaystack.includes(q)) return true;
          const carCompact = carHaystack.replace(/\s|-/g, "");
          if (qCompact.length >= 2 && carCompact.includes(qCompact)) return true;
        }

        const blob = lineItemSearchBlobByDocId.get(doc.id) || "";
        if (blob.includes(q)) return true;
        const blobCompact = blob.replace(/\s|-/g, "");
        if (qCompact.length >= 2 && blobCompact.includes(qCompact)) return true;

        return false;
      });
      }
    }
    if (docType === "QUOTATION") {
      filtered.sort((a, b) =>
        quotationDocNoSearchActive
          ? a.docNo.localeCompare(b.docNo)
          : compareDocNoDescending(a.docNo, b.docNo)
      );
    } else if (docType === "RECEIPT" || docType === "TAX_INVOICE" || docType === "DELIVERY_NOTE") {
      filtered.sort((a, b) => compareDocNoDescending(a.docNo, b.docNo));
    }
    return filtered;
  }, [listDocuments, deferredSearchTerm, statusFilter, prefixFilter, monthFilter, lineItemSearchBlobByDocId, docType, usesMonthScopedLoad, quotationDocNoSearchActive]);

  const taxInvoiceTotals = useMemo(() => {
    if (docType !== "TAX_INVOICE" && docType !== "RECEIPT") return null;
    return processedDocuments.reduce(
      (acc, d) => {
        const net = documentAmountBeforeTax(d);
        const vat = d.vatAmount || 0;
        acc.net += net;
        acc.vat += vat;
        acc.grand += d.grandTotal || 0;
        return acc;
      },
      { net: 0, vat: 0, grand: 0 }
    );
  }, [processedDocuments, docType]);

  const deliveryNoteTotal = useMemo(() => {
    if (docType !== "DELIVERY_NOTE") return null;
    return processedDocuments.reduce((sum, d) => sum + (d.grandTotal || 0), 0);
  }, [processedDocuments, docType]);
  
  const paginatedDocuments = useMemo(() => processedDocuments.slice(currentPage * limitProp, (currentPage + 1) * limitProp), [processedDocuments, currentPage, limitProp]);
  const totalPages = Math.max(1, Math.ceil(processedDocuments.length / limitProp));
  
  useEffect(() => { setCurrentPage(0); }, [searchTerm, statusFilter, prefixFilter, monthFilter, quotationFetchLimit, recentFetchLimit, quotationYear, quotationMonth]);

  /** ใบลดหนี้/เพิ่มหนี้ = แก้ยอดบิล ไม่ควรไปย้อนสถานะงานหรือลิงก์ sales ใน job */
  const shouldUnlinkJobOnCancelOrDelete = (docObj: Document) =>
    docObj.docType !== "CREDIT_NOTE" &&
    docObj.docType !== "DEBIT_NOTE" &&
    docObj.docType !== "RECEIPT";

  const clearReceiptLinksOnSourceDocs = async (batch: ReturnType<typeof writeBatch>, receipt: Document) => {
    if (receipt.docType !== "RECEIPT" || !receipt.referencesDocIds?.length || !db) return;
    for (const refId of receipt.referencesDocIds) {
      const refSnap = await getDoc(doc(db, "documents", refId));
      if (!refSnap.exists()) continue;
      batch.update(refSnap.ref, {
        receiptStatus: deleteField(),
        receiptDocId: deleteField(),
        receiptDocNo: deleteField(),
        updatedAt: serverTimestamp(),
      });
    }
  };

  const unlinkJob = async (batch: any, docObj: Document) => {
    if (!docObj.jobId) return;
    const jobRef = doc(db!, 'jobs', docObj.jobId);
    const jobSnap = await getDoc(jobRef);
    if (jobSnap.exists()) {
      const jobData = jobSnap.data();
      if (jobData.salesDocId === docObj.id) {
        batch.update(jobRef, {
          status: 'DONE',
          salesDocId: deleteField(),
          salesDocNo: deleteField(),
          salesDocType: deleteField(),
          salesDocStatus: deleteField(),
          lastActivityAt: serverTimestamp(),
        });
        const activityRef = doc(collection(jobRef, 'activities'));
        batch.set(activityRef, {
          text: `[System] เอกสาร ${docObj.docNo} ถูกยกเลิก/ลบ: ระบบคืนสถานะงานเป็น "ทำเสร็จ" เพื่อให้ออกบิลใหม่ได้ค่ะ`,
          userName: profile?.displayName || "System",
          userId: profile?.uid || "system",
          createdAt: serverTimestamp(),
        });
      }
    }
  };

  const cleanBillingRun = async (docObj: Document) => {
    if (!db || docObj.docType !== 'BILLING_NOTE') return;
    const monthId = docObj.billingRunId || docObj.docDate.substring(0, 7);
    const customerId = docObj.customerId || docObj.customerSnapshot?.id;
    if (monthId && customerId) {
      try {
        await updateDoc(
          doc(db, 'billingRuns', monthId),
          fpBillingRunCreatedBucket(customerId),
          deleteField(),
          'updatedAt',
          serverTimestamp()
        );
      } catch {
        /* รันอาจไม่มี หรือรหัสกลุ่มไม่ตรง */
      }
    }
    const invoiceIds = docObj.invoiceIds || [];
    if (invoiceIds.length > 0) {
      try {
        await clearBillingNoteLinksByIds(db, invoiceIds);
      } catch {
        /* บิลต้นทางบางใบอาจถูกลบไปแล้ว */
      }
    }
  };

  const confirmCancel = async () => {
    if (!db || !docToAction || !profile) return;
    setIsActionLoading(true);
    try {
      if (docToAction.docType === "RECEIPT") {
        const actor = {
          uid: profile.uid,
          displayName: profile.displayName || "User",
        };
        if (isReceiptPaymentConfirmed(docToAction)) {
          await reverseConfirmedReceipt(db, docToAction, actor);
          toast({
            title: "ยกเลิกใบเสร็จและตัดรายรับเรียบร้อย",
            description: "ใบกำกับพร้อมออกใบเสร็จใหม่และรอยืนยันรับเงินอีกครั้ง",
          });
        } else {
          await cancelUnconfirmedReceipt(db, docToAction, actor);
          toast({ title: "ยกเลิกใบเสร็จเรียบร้อย" });
        }
        return;
      }

      const batch = writeBatch(db);
      const docRef = doc(db, 'documents', docToAction.id);
      const noteLine = `\n[System] ยกเลิกเมื่อ ${safeFormat(new Date(), APP_DATE_FORMAT + ' HH:mm')} โดย ${profile.displayName}`;
      const cancelUpdate: Record<string, unknown> = {
        status: "CANCELLED",
        updatedAt: serverTimestamp(),
        notes: (docToAction.notes || "") + noteLine,
      };
      if (docToAction.docType === "CREDIT_NOTE" || docToAction.docType === "DEBIT_NOTE") {
        cancelUpdate.arObligationId = deleteField();
        cancelUpdate.arStatus = deleteField();
      }
      batch.update(docRef, cancelUpdate);
      if (shouldUnlinkJobOnCancelOrDelete(docToAction)) {
        await unlinkJob(batch, docToAction);
      }
      if (docToAction.docType === "CREDIT_NOTE" || docToAction.docType === "DEBIT_NOTE") {
        const ownArRef = doc(db, "accountingObligations", `AR_${docToAction.id}`);
        const ownArSnap = await getDoc(ownArRef);
        if (ownArSnap.exists() && (ownArSnap.data() as { sourceDocId?: string }).sourceDocId === docToAction.id) {
          batch.delete(ownArRef);
        }
      }
      await batch.commit();
      await cleanBillingRun(docToAction);
      toast({ title: "ยกเลิกเอกสารเรียบร้อย" });
    } catch (err: any) { toast({ variant: 'destructive', title: "Error", description: err.message }); } finally { setIsActionLoading(false); setIsCancelAlertOpen(false); setDocToAction(null); }
  };

  const confirmDelete = async () => {
    if (!db || !docToAction || !profile) return;
    if (docToAction.docType === "RECEIPT" && isReceiptPaymentConfirmed(docToAction)) {
      toast({
        variant: "destructive",
        title: "ไม่สามารถลบได้",
        description: "ใบเสร็จที่ยืนยันรับเงินแล้วให้ใช้ \"ยกเลิก\" เพื่อตัดรายรับแทน",
      });
      setIsDeleteAlertOpen(false);
      setDocToAction(null);
      return;
    }
    setIsActionLoading(true);
    try {
      const batch = writeBatch(db);
      if (docToAction.docType === "RECEIPT") {
        await clearReceiptLinksOnSourceDocs(batch, docToAction);
      }
      if (shouldUnlinkJobOnCancelOrDelete(docToAction)) {
        await unlinkJob(batch, docToAction);
      }
      if (docToAction.docType === "CREDIT_NOTE" || docToAction.docType === "DEBIT_NOTE") {
        const ownArRef = doc(db, "accountingObligations", `AR_${docToAction.id}`);
        const ownArSnap = await getDoc(ownArRef);
        if (ownArSnap.exists() && (ownArSnap.data() as { sourceDocId?: string }).sourceDocId === docToAction.id) {
          batch.delete(ownArRef);
        }
      }
      batch.delete(doc(db, 'documents', docToAction.id));
      await batch.commit();
      await cleanBillingRun(docToAction);
      toast({ title: "ลบเอกสารสำเร็จ" });
    } catch (err: any) { toast({ variant: 'destructive', title: "Error", description: err.message }); } finally { setIsActionLoading(false); setIsDeleteAlertOpen(false); setDocToAction(null); }
  };

  const openBillingReceiptPicker = async (bn: Document) => {
    if (!db) return;
    setBillingReceiptSource(bn);
    setBillingReceiptOpen(true);
    setBillingPickLoading(true);
    setBillingLines([]);
    setBillingSelected({});
    try {
      const ids = bn.invoiceIds || [];
      const rows = await Promise.all(
        ids.map(async (invoiceId) => {
          const s = await getDoc(doc(db, "documents", invoiceId));
          if (!s.exists()) return null;
          const d = s.data() as Document;
          return {
            id: s.id,
            docNo: d.docNo,
            balance: d.paymentSummary?.balance ?? d.grandTotal,
          };
        })
      );
      const ok = rows.filter(Boolean) as { id: string; docNo: string; balance: number }[];
      setBillingLines(ok);
      const sel: Record<string, boolean> = {};
      ok.forEach((r) => {
        sel[r.id] = true;
      });
      setBillingSelected(sel);
    } catch (er: unknown) {
      const msg = er instanceof Error ? er.message : "Unknown error";
      toast({ variant: "destructive", title: "โหลดรายการไม่สำเร็จ", description: msg });
      setBillingReceiptOpen(false);
    } finally {
      setBillingPickLoading(false);
    }
  };

  const confirmRevertPayment = async () => {
    if (!db || !docToAction || !profile) return;
    setIsActionLoading(true);
    try {
      const batch = writeBatch(db);
      if (docToAction.accountingEntryId) batch.delete(doc(db, 'accountingEntries', docToAction.accountingEntryId));
      const docRef = doc(db, 'documents', docToAction.id);
      batch.update(docRef, {
        status: 'APPROVED',
        paymentSummary: { paidTotal: 0, balance: docToAction.grandTotal, paymentStatus: 'UNPAID' },
        receiptStatus: deleteField(),
        accountingEntryId: deleteField(),
        receiptDocId: deleteField(),
        updatedAt: serverTimestamp(),
      });

      // หน้าลูกหนี้ดึงจาก accountingObligations (UNPAID/PARTIAL) — ถ้าไม่รีเซ็ต obligation ที่เคย PAID บิลจะหายจากลูกหนี้แต่ยังโผล่ใน Inbox รอใบเสร็จ
      if (docToAction.docType === 'TAX_INVOICE' || docToAction.docType === 'DELIVERY_NOTE') {
        const arRef = doc(db, 'accountingObligations', `AR_${docToAction.id}`);
        const arSnap = await getDoc(arRef);
        if (arSnap.exists()) {
          const ob = arSnap.data() as AccountingObligation;
          const total = typeof ob.amountTotal === 'number' ? ob.amountTotal : docToAction.grandTotal;
          batch.update(arRef, {
            status: 'UNPAID',
            amountPaid: 0,
            balance: total,
            lastPaymentDate: deleteField(),
            paidOffDate: deleteField(),
            updatedAt: serverTimestamp(),
          });
        }
      }

      await batch.commit();
      toast({ title: "กู้คืนสถานะสำเร็จ" });
    } catch (err: any) { toast({ variant: 'destructive', title: "Error", description: err.message }); } finally { setIsActionLoading(false); setIsRevertAlertOpen(false); setDocToAction(null); }
  };

  const isTwoLineList = docType === "TAX_INVOICE";
  const compactTableClass = cn(
    isTwoLineList ? LIST_ROW_TWO_LINE_CLASS : LIST_ROW_STANDARD_CLASS,
    !isTwoLineList && "[&_td]:whitespace-nowrap"
  );

  return (
    <>
      <Card>
        <CardContent className="pt-6 space-y-4">
          {indexErrorUrl && (
            <Alert variant="destructive">
              <AlertCircle className="h-4 w-4" />
              <AlertTitle>ต้องสร้างดัชนี (Index) ก่อน</AlertTitle>
              <Button asChild variant="outline" size="sm" className="mt-2"><a href={indexErrorUrl} target="_blank" rel="noopener noreferrer"><ExternalLink className="mr-2 h-4 w-4" /> สร้าง Index</a></Button>
            </Alert>
          )}
          {(docType === "TAX_INVOICE" || docType === "RECEIPT") && taxInvoiceTotals && !hideSummaryForOfficeStaff && (
            <div className="flex justify-end gap-2">
              <div className="rounded-md border bg-background px-4 py-2 min-w-[160px] text-right">
                <div className="text-[11px] text-muted-foreground">ยอดก่อนภาษี</div>
                <div className="text-sm font-bold">{taxInvoiceTotals.net.toLocaleString("th-TH", { minimumFractionDigits: 2 })}</div>
              </div>
              <div className="rounded-md border bg-background px-4 py-2 min-w-[120px] text-right">
                <div className="text-[11px] text-muted-foreground">ภาษี</div>
                <div className="text-sm font-bold">{taxInvoiceTotals.vat.toLocaleString("th-TH", { minimumFractionDigits: 2 })}</div>
              </div>
              <div className="rounded-md border bg-background px-4 py-2 min-w-[160px] text-right">
                <div className="text-[11px] text-muted-foreground">ยอดสุทธิ</div>
                <div className="text-sm font-bold">{taxInvoiceTotals.grand.toLocaleString("th-TH", { minimumFractionDigits: 2 })}</div>
              </div>
            </div>
          )}
          {docType === "DELIVERY_NOTE" && deliveryNoteTotal != null && !hideSummaryForOfficeStaff && (
            <div className="flex justify-end gap-2">
              <div className="rounded-md border bg-background px-4 py-2 min-w-[180px] text-right">
                <div className="text-[11px] text-muted-foreground">ยอดรวม</div>
                <div className="text-sm font-bold">{deliveryNoteTotal.toLocaleString("th-TH", { minimumFractionDigits: 2 })}</div>
              </div>
            </div>
          )}
          <div className="flex flex-col md:flex-row gap-3">
            <div className="w-full md:w-48"><Select value={prefixFilter} onValueChange={setPrefixFilter}><SelectTrigger className="bg-background"><div className="flex items-center gap-2"><Hash className="h-3.5 w-3.5 text-muted-foreground"/><SelectValue placeholder="Prefix..." /></div></SelectTrigger><SelectContent><SelectItem value="ALL">ทุก Prefix</SelectItem>{availablePrefixes.map(p => (<SelectItem key={p} value={p}>{p}</SelectItem>))}</SelectContent></Select></div>
            {usesMonthScopedLoad && (
              <div className="w-full md:w-40">
                <Select value={monthFilter} onValueChange={setMonthFilter}>
                  <SelectTrigger className="bg-background">
                    <div className="flex items-center gap-2"><Filter className="h-3.5 w-3.5 text-muted-foreground"/><SelectValue placeholder="เดือน..." /></div>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ALL">ทุกเดือน</SelectItem>
                    {availableMonths.map((m) => (
                      <SelectItem key={m} value={m}>{m}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            <div className="relative flex-1"><Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" /><Input
              placeholder={
                docType === "TAX_INVOICE"
                  ? "ค้นหาเลขบิล, เลขที่ใบเสร็จ, ชื่อผู้ติดต่อ, ชื่อบนใบกำกับ, เบอร์โทร, เลขทะเบียน, อะไหล่..."
                  : docType === "QUOTATION"
                    ? "ค้นหาชื่อลูกค้า, เบอร์โทร, เลขบิล, เลขทะเบียน, รหัส/รายการอะไหล่..."
                    : docType === "WITHHOLDING_TAX"
                    ? "ค้นหาเลขที่, ชื่อผู้รับเงิน, เลขผู้เสียภาษี, เลขบิลซื้อ..."
                    : "ค้นหาชื่อลูกค้า, เบอร์โทร, เลขบิล, เลขทะเบียน, อะไหล่..."
              }
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="pl-10 bg-background"
            /></div>
            {docType === "QUOTATION" && (
              <>
                <div className="w-full md:w-32">
                  <Select value={quotationYear} onValueChange={(year) => {
                    if (quotationDateScope(year, quotationMonth).mode !== "recent") setQuotationScopedLoading(true);
                    setQuotationYear(year);
                  }}>
                    <SelectTrigger className="bg-background">
                      <SelectValue placeholder="ปี" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="ALL">ทุกปี</SelectItem>
                      {quotationYearChoices().map((year) => (
                        <SelectItem key={year} value={year}>{year}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="w-full md:w-40">
                  <Select value={quotationMonth} onValueChange={(month) => {
                    if (quotationDateScope(quotationYear, month).mode !== "recent") setQuotationScopedLoading(true);
                    setQuotationMonth(month);
                  }}>
                    <SelectTrigger className="bg-background">
                      <SelectValue placeholder="เดือน" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="ALL">ทุกเดือน</SelectItem>
                      {THAI_MONTH_OPTIONS.map(([value, label]) => (
                        <SelectItem key={value} value={value}>{label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </>
            )}
            <div className="w-full md:w-56"><Select value={statusFilter} onValueChange={setStatusFilter}><SelectTrigger className="bg-background"><div className="flex items-center gap-2"><Filter className="h-3.5 w-3.5 text-muted-foreground"/><SelectValue placeholder="สถานะ..." /></div></SelectTrigger><SelectContent>{uniqueStatuses.map(status => (<SelectItem key={status} value={status}>{status === "ALL" ? "ทุกสถานะ" : docStatusLabel(status, docType)}</SelectItem>))}</SelectContent></Select></div>
          </div>
          {usesMonthScopedLoad && (
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 rounded-md border border-dashed bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
              <span>
                {monthFilter === "ALL"
                  ? `โหมดทุกเดือนโหลดเฉพาะ ${allDocuments.length} ฉบับล่าสุด (สูงสุด ${recentFetchLimit}) — เลือกเดือนเพื่อดูทั้งเดือนและยอดรวมเดือนนั้น`
                  : `แสดงเอกสารเดือน ${monthFilter} ทั้งเดือน`}
              </span>
              {monthFilter === "ALL" && allDocuments.length >= recentFetchLimit && recentFetchLimit < RECENT_ALL_MONTHS_LIMIT_MAX && (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="shrink-0"
                  onClick={() => setRecentFetchLimit((n) => Math.min(n + 200, RECENT_ALL_MONTHS_LIMIT_MAX))}
                >
                  โหลดเพิ่ม (+200 ฉบับ)
                </Button>
              )}
            </div>
          )}
          {docType === "QUOTATION" && (
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 rounded-md border border-dashed bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
              <span>
                {quotationDocNoSearchActive
                  ? "ค้นหาเลขที่จากทั้งระบบ (เช่น 029 → QJ2026-0290, 0291, …)"
                  : deferredSearchTerm.length >= 2
                    ? "ค้นหาชื่อลูกค้า/เบอร์โทร/ทะเบียน — ทำงานในรายการที่โหลดแล้ว"
                    : quotationScope.mode === "recent"
                      ? `ทุกปี ทุกเดือน แสดง ${allDocuments.length} ใบล่าสุด (โหลดสูงสุด ${quotationFetchLimit} ฉบับ)`
                      : quotationMonth === "ALL"
                        ? `แสดงใบเสนอราคาปี ${quotationYear} ทั้งปี (${quotationScopedDocuments.length} ฉบับ)`
                        : quotationYear === "ALL"
                          ? `แสดงเดือน${THAI_MONTH_OPTIONS.find(([value]) => value === quotationMonth)?.[1] || quotationMonth} ของทุกปีในช่วงที่เลือก (${quotationScopedDocuments.length} ฉบับ)`
                          : `แสดงใบเสนอราคา ${THAI_MONTH_OPTIONS.find(([value]) => value === quotationMonth)?.[1] || quotationMonth} ${quotationYear} (${quotationScopedDocuments.length} ฉบับ)`}
              </span>
              {quotationScope.mode === "recent" && allDocuments.length >= quotationFetchLimit && quotationFetchLimit < 1000 && (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="shrink-0"
                  onClick={() => setQuotationFetchLimit((n) => Math.min(n + 200, 1000))}
                >
                  โหลดเพิ่ม (+200 ฉบับ)
                </Button>
              )}
            </div>
          )}
          {listLoading ? (<div className="flex justify-center p-8"><Loader2 className="animate-spin h-8 w-8" /></div>) : (<div className={cn("border rounded-md", compactTableClass)}><Table className={docType === "QUOTATION" ? "table-fixed" : undefined}><TableHeader><TableRow><TableHead className={docType === "QUOTATION" ? "w-[13%]" : undefined}>เลขที่</TableHead><TableHead className={docType === "QUOTATION" ? "w-[11%]" : undefined}>วันที่</TableHead><TableHead className={docType === "QUOTATION" ? "w-[24%]" : undefined}>{docType === "WITHHOLDING_TAX" ? "ผู้รับเงิน" : "ลูกค้า"}</TableHead><TableHead className={docType === "QUOTATION" ? "w-[12%]" : undefined}>สถานะ</TableHead>{docType === "TAX_INVOICE" ? <TableHead className="whitespace-nowrap">เลขที่ใบเสร็จ</TableHead> : null}{docType === "QUOTATION" ? (<><TableHead className="w-[13%] text-right">ราคาก่อนภาษี</TableHead><TableHead className="w-[10%] text-right">ภาษี</TableHead><TableHead className="w-[12%] text-right">ราคาสุทธิ</TableHead></>) : docType === "TAX_INVOICE" || docType === "RECEIPT" ? (<><TableHead className="text-right">ยอดก่อนภาษี</TableHead><TableHead className="text-right">ภาษี</TableHead><TableHead className="text-right">ยอดรวม</TableHead></>) : docType === "WITHHOLDING_TAX" ? (<><TableHead className="text-right">ฐานหัก</TableHead><TableHead className="text-right">หัก ณ ที่จ่าย</TableHead></>) : <TableHead className="text-right">ยอดสุทธิ</TableHead>}<TableHead className="text-right w-[100px]">จัดการ</TableHead></TableRow></TableHeader><TableBody>{paginatedDocuments.length > 0 ? paginatedDocuments.map(docItem => {
                    const displayStatus = getDocDisplayStatus(docItem);
                    const viewPath = docItem.docType === "WITHHOLDING_TAX"
                      ? `/app/management/accounting/documents/withholding-tax/${docItem.id}/print`
                      : docItem.docType === 'DELIVERY_NOTE' ? `/app/office/documents/delivery-note/${docItem.id}` : (docItem.docType === 'TAX_INVOICE' ? `/app/office/documents/tax-invoice/${docItem.id}` : `/app/documents/${docItem.id}`);
                    const quotationViewOnly = docItem.docType === "QUOTATION" && !isLatestQuotationRevision(docItem, listDocuments);
                    const editPath = quotationViewOnly ? null : ((['TAX_INVOICE', 'DELIVERY_NOTE', 'QUOTATION'].includes(docItem.docType) && baseContext === 'office') ? `/app/office/documents/${docItem.docType.toLowerCase().replace('_', '-')}/new?editDocId=${docItem.id}` : (docItem.docType === 'RECEIPT' ? `/app/management/accounting/documents/receipt?tab=new&editDocId=${docItem.id}` : null));
                    const contactName = docItem.docType === "WITHHOLDING_TAX"
                      ? docItem.payeeSnapshot?.name || docItem.payeeSnapshot?.companyName || docItem.receiverName || "—"
                      : docItem.docType === "RECEIPT"
                        ? taxDocumentCustomerDisplayName(docItem.customerSnapshot) || docItem.customerSnapshot?.name || "—"
                        : docItem.customerSnapshot?.name || "—";
                    const taxInvoiceName =
                      docItem.docType === "TAX_INVOICE"
                        ? (docItem.customerSnapshot?.taxName || "").trim()
                        : "";
                    const showTaxSubline =
                      docItem.docType === "TAX_INVOICE" &&
                      taxInvoiceName &&
                      taxInvoiceName !== (docItem.customerSnapshot?.name || "").trim();
                    const whtBase = docItem.paidAmountGross ?? docItem.net ?? 0;
                    const whtAmount = docItem.withholdingAmount ?? 0;
                    return (<TableRow key={docItem.id}><TableCell className="font-mono font-bold text-primary leading-none text-xs">{docItem.docNo}</TableCell><TableCell className="text-xs leading-none">{safeFormat(new Date(docItem.docDate), APP_DATE_FORMAT)}</TableCell><TableCell className={cn("text-sm align-middle", !isTwoLineList && "overflow-hidden")}><div className={cn("font-medium truncate", isTwoLineList ? "leading-tight" : "leading-none")}>{contactName}</div>{showTaxSubline ? (<div className="text-xs text-muted-foreground mt-0.5 leading-tight truncate">{taxInvoiceName}</div>) : docItem.docType === "WITHHOLDING_TAX" && docItem.sourcePurchaseDocNo ? (<div className="text-xs text-muted-foreground mt-0.5 leading-tight truncate">บิลซื้อ: {docItem.sourcePurchaseDocNo}</div>) : null}</TableCell><TableCell><Badge variant={displayStatus.variant} className={cn("text-[10px] px-1.5 leading-none", isTwoLineList ? "h-5" : "h-4")}>{displayStatus.label}</Badge></TableCell>{docType === "TAX_INVOICE" ? <TableCell className="whitespace-nowrap">{taxInvoiceReceiptNumberCell(docItem)}</TableCell> : null}{docType === "QUOTATION" ? (<><TableCell className="text-right font-bold">{documentAmountBeforeTax(docItem).toLocaleString('th-TH', { minimumFractionDigits: 2 })}</TableCell><TableCell className="text-right font-bold">{(docItem.vatAmount || 0).toLocaleString('th-TH', { minimumFractionDigits: 2 })}</TableCell><TableCell className="text-right font-bold">{(docItem.grandTotal || 0).toLocaleString('th-TH', { minimumFractionDigits: 2 })}</TableCell></>) : docType === "TAX_INVOICE" || docType === "RECEIPT" ? (<><TableCell className="text-right font-bold">{documentAmountBeforeTax(docItem).toLocaleString('th-TH', { minimumFractionDigits: 2 })}</TableCell><TableCell className="text-right font-bold">{(docItem.vatAmount || 0).toLocaleString('th-TH', { minimumFractionDigits: 2 })}</TableCell><TableCell className="text-right font-bold">{(docItem.grandTotal || 0).toLocaleString('th-TH', { minimumFractionDigits: 2 })}</TableCell></>) : docType === "WITHHOLDING_TAX" ? (<><TableCell className="text-right font-bold">{whtBase.toLocaleString('th-TH', { minimumFractionDigits: 2 })}</TableCell><TableCell className="text-right font-bold text-amber-700">{whtAmount.toLocaleString('th-TH', { minimumFractionDigits: 2 })}</TableCell></>) : <TableCell className="text-right font-bold">{(docItem.grandTotal || 0).toLocaleString('th-TH', { minimumFractionDigits: 2 })}</TableCell>}<TableCell className="text-right"><DropdownMenu><DropdownMenuTrigger asChild><Button variant="ghost" size="icon" className={isTwoLineList ? "h-8 w-8" : "h-6 w-6"}><MoreHorizontal className="h-4 w-4" /></Button></DropdownMenuTrigger><DropdownMenuContent align="end"><DropdownMenuItem onSelect={() => router.push(viewPath)}><Eye className="mr-2 h-4 w-4"/> {docItem.docType === "WITHHOLDING_TAX" ? "พิมพ์ 50 ทวิ" : "ดูรายละเอียด"}</DropdownMenuItem>{docItem.docType === 'QUOTATION' && !quotationViewOnly && canMarkQuotationOffered(docItem.status) && canManageDocs && (<DropdownMenuItem onSelect={(e) => { e.preventDefault(); void handleMarkQuotationOffered(docItem); }}><Send className="mr-2 h-4 w-4"/> เสนอราคาลูกค้าแล้ว</DropdownMenuItem>)}{docItem.docType === 'BILLING_NOTE' && baseContext === 'accounting' && docItem.invoiceIds && docItem.invoiceIds.length > 0 && (<DropdownMenuItem onSelect={(e) => e.preventDefault()} onClick={() => { void openBillingReceiptPicker(docItem); }}><Receipt className="mr-2 h-4 w-4"/> ออกใบเสร็จ (เลือกบิลย่อย)</DropdownMenuItem>)}{editPath && canManageDocs && (<DropdownMenuItem onSelect={() => router.push(editPath)} disabled={docItem.status === 'PAID' && !isUserAdmin}><Edit className="mr-2 h-4 w-4"/> แก้ไข</DropdownMenuItem>)}{canSendTaxInvoiceToAccountingReview(docItem.docType, docItem.status) && canManageDocs && (<DropdownMenuItem onSelect={(e) => { e.preventDefault(); setDocToAction(docItem); setIsSendReviewAlertOpen(true); }}><Send className="mr-2 h-4 w-4"/> ส่งให้บัญชีตรวจสอบ</DropdownMenuItem>)}{baseContext === 'accounting' && isDocumentAwaitingReceipt(docItem) && (docItem.docType === 'TAX_INVOICE' || docItem.docType === 'DEBIT_NOTE') && (<DropdownMenuItem onSelect={() => router.push(`/app/management/accounting/documents/receipt?tab=new&from=tax-invoice-list&customerId=${encodeURIComponent(docItem.customerId || docItem.customerSnapshot?.id || '')}&sourceDocId=${docItem.id}&presetAmount=${encodeURIComponent(String(docItem.paymentSummary?.balance ?? docItem.grandTotal ?? 0))}`)}><Receipt className="mr-2 h-4 w-4"/> ออกใบเสร็จ</DropdownMenuItem>)}{isUserAdmin && docItem.status === 'PAID' && !docItem.receiptDocId && (<DropdownMenuItem onSelect={(e) => { e.preventDefault(); setDocToAction(docItem); setIsRevertAlertOpen(true); }} className="text-amber-600 focus:text-amber-600 font-bold"><RotateCcw className="mr-2 h-4 w-4" /> กู้คืนเพื่อออกใบเสร็จ</DropdownMenuItem>)}{canManageDocs && docType !== 'QUOTATION' && docItem.docType !== 'WITHHOLDING_TAX' && (<DropdownMenuItem onSelect={(e) => { e.preventDefault(); setDocToAction(docItem); setIsCancelAlertOpen(true); }} disabled={docItem.status === 'CANCELLED' || (docItem.status === 'PAID' && !isUserAdmin)}><XCircle className="mr-2 h-4 w-4"/> ยกเลิก</DropdownMenuItem>)}{isUserAdmin && docItem.docType !== 'WITHHOLDING_TAX' && (<DropdownMenuItem onSelect={(e) => { e.preventDefault(); setDocToAction(docItem); setIsDeleteAlertOpen(true); }} className="text-destructive focus:text-destructive"><Trash2 className="mr-2 h-4 w-4" /> ลบ</DropdownMenuItem>)}</DropdownMenuContent></DropdownMenu></TableCell></TableRow>)}) : <TableRow><TableCell colSpan={docType === "TAX_INVOICE" ? 9 : docType === "QUOTATION" ? 8 : docType === "RECEIPT" ? 8 : docType === "WITHHOLDING_TAX" ? 7 : 6} className="h-24 text-center italic text-muted-foreground">ไม่พบเอกสาร</TableCell></TableRow>}</TableBody></Table></div>)}
        </CardContent>
        {totalPages > 1 && (<CardFooter className="justify-center"><div className="flex items-center gap-2"><Button variant="outline" size="sm" onClick={() => setCurrentPage(p => p - 1)} disabled={currentPage === 0}><ChevronLeft className="h-4 w-4" /></Button><span className="text-xs text-muted-foreground">หน้า {currentPage + 1} จาก {totalPages}</span><Button variant="outline" size="sm" onClick={() => setCurrentPage(p => p + 1)} disabled={currentPage >= totalPages - 1}><ChevronRight className="h-4 w-4" /></Button></div></CardFooter>)}
      </Card>
      <AlertDialog open={isCancelAlertOpen} onOpenChange={setIsCancelAlertOpen}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>ยกเลิกเอกสาร {docToAction?.docNo}</AlertDialogTitle><AlertDialogDescription>
        {docToAction ? cancelDialogDescription(docToAction) : ""}
      </AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel disabled={isActionLoading}>ปิด</AlertDialogCancel><AlertDialogAction onClick={confirmCancel} disabled={isActionLoading}>{isActionLoading ? <Loader2 className="h-4 w-4 animate-spin"/> : 'ยืนยันยกเลิก'}</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
      <AlertDialog open={isDeleteAlertOpen} onOpenChange={setIsDeleteAlertOpen}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>ลบเอกสาร {docToAction?.docNo}</AlertDialogTitle><AlertDialogDescription>
        {docToAction ? deleteDialogDescription(docToAction) : ""}
      </AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel disabled={isActionLoading}>ปิด</AlertDialogCancel><AlertDialogAction onClick={confirmDelete} disabled={isActionLoading} className="bg-destructive hover:bg-destructive/90">{isActionLoading ? <Loader2 className="h-4 w-4 animate-spin"/> : 'ยืนยันลบถาวร'}</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
      <AlertDialog open={isRevertAlertOpen} onOpenChange={setIsRevertAlertOpen}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>กู้คืนเพื่อออกใบเสร็จ?</AlertDialogTitle><AlertDialogDescription>ระบบจะลบรายการรับเงินในสมุดบัญชีของบิลนี้ออก และเปลี่ยนสถานะกลับเป็น "รอออกใบเสร็จ" เพื่อให้คุณจัดการตามระบบใหม่ที่ถูกต้องได้ค่ะ</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel disabled={isActionLoading}>ยกเลิก</AlertDialogCancel><AlertDialogAction onClick={confirmRevertPayment} disabled={isActionLoading} className="bg-amber-600 hover:bg-amber-700">ยืนยันกู้คืน</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
      <AlertDialog open={isSendReviewAlertOpen} onOpenChange={(open) => { if (!isActionLoading) setIsSendReviewAlertOpen(open); }}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>ส่งให้บัญชีตรวจสอบ {docToAction?.docNo}?</AlertDialogTitle><AlertDialogDescription>เอกสารจะเข้า Inbox ฝ่ายบัญชี (สถานะรอตรวจสอบ) เลขที่ใช้ตามเดิม</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel disabled={isActionLoading}>ยกเลิก</AlertDialogCancel><AlertDialogAction onClick={() => void confirmSendTaxInvoiceReview()} disabled={isActionLoading}>{isActionLoading ? <Loader2 className="h-4 w-4 animate-spin"/> : "ยืนยันส่งบัญชี"}</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>

      <Dialog
        open={billingReceiptOpen}
        onOpenChange={(o) => {
          if (!o) {
            setBillingReceiptOpen(false);
            setBillingReceiptSource(null);
            setBillingLines([]);
            setBillingSelected({});
          }
        }}
      >
        <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>ออกใบเสร็จจากใบวางบิล</DialogTitle>
            <DialogDescription>
              เลือกบิลย่อยที่จะรวมในใบเสร็จ (เทียบเท่าการเลือกทีละใบในหน้าลูกหนี้) — {billingReceiptSource?.docNo}
            </DialogDescription>
          </DialogHeader>
          {billingPickLoading ? (
            <div className="flex justify-center py-8">
              <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
            </div>
          ) : (
            <div className="space-y-3 py-2">
              {billingLines.map((row) => (
                <label
                  key={row.id}
                  className="flex items-center gap-3 rounded-md border p-3 cursor-pointer hover:bg-muted/40"
                >
                  <Checkbox
                    checked={!!billingSelected[row.id]}
                    onCheckedChange={(v) =>
                      setBillingSelected((prev) => ({ ...prev, [row.id]: v === true }))
                    }
                  />
                  <div className="flex-1 min-w-0">
                    <div className="font-mono text-sm font-medium">{row.docNo}</div>
                    <div className="text-xs text-muted-foreground">
                      ยอดคงค้าง {row.balance.toLocaleString("th-TH", { minimumFractionDigits: 2 })}
                    </div>
                  </div>
                </label>
              ))}
            </div>
          )}
          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              variant="outline"
              onClick={() => {
                setBillingReceiptOpen(false);
                setBillingReceiptSource(null);
              }}
            >
              ปิด
            </Button>
            <Button
              disabled={
                billingPickLoading ||
                !billingReceiptSource ||
                !Object.entries(billingSelected).some(([, v]) => v)
              }
              className="bg-green-600 hover:bg-green-700"
              onClick={() => {
                if (!billingReceiptSource) return;
                const ids = Object.entries(billingSelected)
                  .filter(([, v]) => v)
                  .map(([k]) => k);
                if (ids.length === 0) return;
                const customerId =
                  billingReceiptSource.customerId || billingReceiptSource.customerSnapshot?.id || "";
                const q = new URLSearchParams();
                q.set("tab", "new");
                if (customerId) q.set("customerId", customerId);
                q.set("sourceDocIds", ids.join(","));
                router.push(`/app/management/accounting/documents/receipt?${q.toString()}`);
                setBillingReceiptOpen(false);
                setBillingReceiptSource(null);
              }}
            >
              <Receipt className="mr-2 h-4 w-4" />
              ไปหน้าออกใบเสร็จ
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}