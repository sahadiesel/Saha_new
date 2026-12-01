"use client";

import { useState, useMemo, useEffect } from "react";
import Link from "next/link";
import { collection, onSnapshot, query, orderBy, where, limit, deleteDoc, doc, runTransaction, serverTimestamp } from "firebase/firestore";
import { useFirebase } from "@/firebase";
import { useAuth } from "@/context/auth-context";
import { useToast } from "@/hooks/use-toast";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Loader2, PlusCircle, Search, MoreHorizontal, Eye, Edit, Trash2, Filter, Package, Wrench, Ban } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogHeader, AlertDialogTitle, AlertDialogFooter } from "@/components/ui/alert-dialog";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import type { PurchaseDoc } from "@/lib/types";
import { isPurchaseDocServiceLike } from "@/firebase/purchases";
import { WithId } from "@/firebase/firestore/use-collection";
import { safeFormat, APP_DATE_FORMAT, normalizeGregorianDateOnlyString } from "@/lib/date-utils";
import { useRouter } from "next/navigation";
import { cn } from "@/lib/utils";
import { LIST_ROW_STANDARD_CLASS } from "@/lib/list-row-density";

// Status Badge & Tooltip Helper (Thai Labels)
const getStatusDisplay = (status?: PurchaseDoc['status']) => {
  switch (status) {
    case 'DRAFT': 
      return { label: "ฉบับร่าง", description: "ยังไม่ส่งตรวจ", variant: "secondary" as const };
    case 'PENDING_REVIEW': 
      return { label: "รอตรวจสอบ", description: "ส่งให้ฝ่ายบัญชีแล้ว", variant: "outline" as const };
    case 'REJECTED': 
      return { label: "ตีกลับแก้ไข", description: "บัญชีส่งกลับมาให้แก้ไข", variant: "destructive" as const };
    case 'APPROVED': 
      return { label: "อนุมัติแล้ว", description: "บัญชีตรวจสอบถูกต้องแล้ว", variant: "default" as const };
    case 'UNPAID': 
      return { label: "รอชำระเงิน", description: "รอการบันทึกจ่ายเงิน", variant: "default" as const };
    case 'PAID': 
      return { label: "จ่ายแล้ว", description: "จ่ายเงินและลงบัญชีแล้ว", variant: "default" as const };
    case 'CANCELLED': 
      return { label: "ยกเลิก", description: "ยกเลิกการใช้งาน", variant: "destructive" as const };
    default: 
      return { label: status || "-", description: "", variant: "outline" as const };
  }
};

const formatCurrency = (value: number) => {
  return (value ?? 0).toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};

/** docDate เป็น YYYY-MM-DD — คืนวันแรก/วันสุดท้ายของเดือน YYYY-MM */
function purchaseMonthBounds(yyyyMm: string): { start: string; end: string } {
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

/** โหลดล่าสุดสำหรับมุมมอง "ทุกเดือน" และใช้สร้างรายการเดือนใน dropdown */
const RECENT_PURCHASE_DOCS_LIMIT = 2500;

const canCancelPurchase = (status?: PurchaseDoc["status"]) =>
  status === "DRAFT" || status === "REJECTED" || status === "PENDING_REVIEW";

/** งานที่ออฟฟิศยังต้องทำ — ต้องเห็นแม้วันที่ในบิลจะไม่อยู่ในเดือนที่เลือก */
const ACTIONABLE_PURCHASE_STATUSES: PurchaseDoc["status"][] = ["DRAFT", "PENDING_REVIEW", "REJECTED"];

function purchaseDocMonthKey(docDate: unknown): string {
  if (typeof docDate !== "string" || docDate.length < 7) return "";
  return normalizeGregorianDateOnlyString(docDate).slice(0, 7);
}

function purchaseMatchesSearch(purchaseDoc: Pick<PurchaseDoc, "docNo" | "invoiceNo" | "vendorSnapshot">, term: string): boolean {
  const q = term.toLowerCase();
  const vendor = purchaseDoc.vendorSnapshot;
  return (
    (purchaseDoc.docNo || "").toLowerCase().includes(q) ||
    (vendor?.shortName || "").toLowerCase().includes(q) ||
    (vendor?.companyName || "").toLowerCase().includes(q) ||
    (purchaseDoc.invoiceNo || "").toLowerCase().includes(q)
  );
}

export default function PurchaseDocsListPage() {
  const { db } = useFirebase();
  const { toast } = useToast();
  const { profile } = useAuth();
  const router = useRouter();

  const [recentDocs, setRecentDocs] = useState<WithId<PurchaseDoc>[]>([]);
  const [monthScopedDocs, setMonthScopedDocs] = useState<WithId<PurchaseDoc>[]>([]);
  const [actionableDocs, setActionableDocs] = useState<WithId<PurchaseDoc>[]>([]);
  const [recentLoading, setRecentLoading] = useState(true);
  /** เริ่ม true เพื่อไม่ให้แว็บ "ไม่พบเอกสาร" ก่อน snapshot เดือนที่เลือกจะมา */
  const [monthScopedLoading, setMonthScopedLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [monthFilter, setMonthFilter] = useState(() => {
    const now = new Date();
    const month = String(now.getMonth() + 1).padStart(2, "0");
    return `${now.getFullYear()}-${month}`;
  });
  const [docToDelete, setDocToDelete] = useState<WithId<PurchaseDoc> | null>(null);
  const [docToCancel, setDocToCancel] = useState<WithId<PurchaseDoc> | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isCancelling, setIsCancelling] = useState(false);
  const [isCreateDialogOpen, setIsCreateDialogOpen] = useState(false);

  const isAdmin = profile?.role === 'ADMIN';

  useEffect(() => {
    if (!db) return;
    setRecentLoading(true);
    const q = query(
      collection(db, "purchaseDocs"),
      orderBy("docDate", "desc"),
      limit(RECENT_PURCHASE_DOCS_LIMIT)
    );
    const unsubscribe = onSnapshot(q, (snapshot) => {
      setRecentDocs(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as WithId<PurchaseDoc>)));
      setRecentLoading(false);
    }, (error) => {
      console.error("Error loading purchase documents: ", error);
      toast({ variant: "destructive", title: "เกิดข้อผิดพลาด", description: "ไม่สามารถโหลดข้อมูลการซื้อได้" });
      setRecentLoading(false);
    });
    return () => unsubscribe();
  }, [db, toast]);

  useEffect(() => {
    if (!db || monthFilter === "ALL") {
      setMonthScopedDocs([]);
      setMonthScopedLoading(false);
      return;
    }
    const { start, end } = purchaseMonthBounds(monthFilter);
    setMonthScopedLoading(true);
    const q = query(
      collection(db, "purchaseDocs"),
      where("docDate", ">=", start),
      where("docDate", "<=", end),
      orderBy("docDate", "desc")
    );
    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        setMonthScopedDocs(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as WithId<PurchaseDoc>)));
        setMonthScopedLoading(false);
      },
      (error) => {
        console.error("Error loading purchase documents by month: ", error);
        toast({
          variant: "destructive",
          title: "เกิดข้อผิดพลาด",
          description: "ไม่สามารถโหลดรายการตามเดือนที่เลือกได้",
        });
        setMonthScopedDocs([]);
        setMonthScopedLoading(false);
      }
    );
    return () => unsubscribe();
  }, [db, monthFilter, toast]);

  useEffect(() => {
    if (!db) return;
    const q = query(
      collection(db, "purchaseDocs"),
      where("status", "in", ACTIONABLE_PURCHASE_STATUSES)
    );
    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        setActionableDocs(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as WithId<PurchaseDoc>)));
      },
      (error) => {
        console.error("Error loading actionable purchase documents: ", error);
        toast({
          variant: "destructive",
          title: "เกิดข้อผิดพลาด",
          description: "ไม่สามารถโหลดรายการที่ต้องแก้ไขได้",
        });
      }
    );
    return () => unsubscribe();
  }, [db, toast]);

  const tableSourceDocs =
    monthFilter === "ALL" ? recentDocs : monthScopedDocs;

  const listLoading = monthFilter === "ALL" ? recentLoading : monthScopedLoading;

  const availableMonths = useMemo(() => {
    const months = new Set<string>();
    recentDocs.forEach((d) => {
      if (typeof d.docDate === "string" && d.docDate.length >= 7) {
        months.add(d.docDate.slice(0, 7));
      }
    });
    if (monthFilter !== "ALL") {
      months.add(monthFilter);
    }
    return Array.from(months).sort((a, b) => b.localeCompare(a));
  }, [recentDocs, monthFilter]);

  const filteredDocs = useMemo(() => {
    let result = [...tableSourceDocs];

    if (monthFilter !== "ALL") {
      result = result.filter((doc) => purchaseDocMonthKey(doc.docDate) === monthFilter);
    }

    if (statusFilter !== "ALL") {
      result = result.filter(doc => doc.status === statusFilter);
    }

    if (searchTerm.trim()) {
      result = result.filter(doc => purchaseMatchesSearch(doc, searchTerm.trim()));
    }
    
    return result;
  }, [tableSourceDocs, searchTerm, statusFilter, monthFilter]);

  const visibleDocIds = useMemo(() => new Set(tableSourceDocs.map((d) => d.id)), [tableSourceDocs]);

  /** ตีกลับ/ร่าง/รอตรวจ ที่ตารางเดือนนี้ไม่โหลด เพราะวันที่ในบิลอยู่นอกเดือน */
  const actionableOutsideView = useMemo(() => {
    const term = searchTerm.trim();
    return actionableDocs
      .filter((d) => !visibleDocIds.has(d.id))
      .filter((d) => statusFilter === "ALL" || d.status === statusFilter)
      .filter((d) => !term || purchaseMatchesSearch(d, term))
      .sort((a, b) => (b.docDate || "").localeCompare(a.docDate || ""));
  }, [actionableDocs, visibleDocIds, searchTerm, statusFilter]);

  const totals = useMemo(() => {
    return filteredDocs.reduce(
      (acc, d) => {
        acc.net += d.net ?? 0;
        acc.vat += d.withTax ? (d.vatAmount ?? 0) : 0;
        acc.grand += d.grandTotal ?? 0;
        return acc;
      },
      { net: 0, vat: 0, grand: 0 }
    );
  }, [filteredDocs]);

  const handleDelete = async () => {
    if (!db || !docToDelete) return;
    setIsDeleting(true);
    try {
        await deleteDoc(doc(db, "purchaseDocs", docToDelete.id));
        toast({ title: "ลบเอกสารสำเร็จ" });
    } catch (e: any) {
        toast({ variant: 'destructive', title: "ลบไม่สำเร็จ", description: e.message });
    } finally {
        setIsDeleting(false);
        setDocToDelete(null);
    }
  };

  const handleCancel = async () => {
    if (!db || !docToCancel) return;
    setIsCancelling(true);
    try {
      await runTransaction(db, async (transaction) => {
        const purchaseRef = doc(db, "purchaseDocs", docToCancel.id);
        const purchaseSnap = await transaction.get(purchaseRef);
        if (!purchaseSnap.exists()) throw new Error("ไม่พบเอกสาร");
        const data = purchaseSnap.data() as PurchaseDoc;
        if (!canCancelPurchase(data.status)) {
          throw new Error("เอกสารถูกบันทึกบัญชีแล้ว ยกเลิกจากหน้านี้ไม่ได้");
        }
        if (data.apObligationId || data.accountingEntryId) {
          throw new Error("เอกสารถูกบันทึกบัญชีแล้ว ยกเลิกจากหน้านี้ไม่ได้");
        }

        const claimRef = doc(db, "purchaseClaims", `CLAIM_${docToCancel.id}`);
        const claimSnap = await transaction.get(claimRef);
        if (claimSnap.exists() && claimSnap.data().status === "APPROVED") {
          throw new Error("บัญชียืนยันรายการนี้แล้ว ยกเลิกจากหน้านี้ไม่ได้");
        }

        const partReads: { partRef: ReturnType<typeof doc>; qty: number; stockQty: number }[] = [];
        if (data.isReceived) {
          for (const item of data.items || []) {
            if (!item.partId) continue;
            const partRef = doc(db, "parts", item.partId);
            const partSnap = await transaction.get(partRef);
            if (!partSnap.exists()) continue;
            partReads.push({
              partRef,
              qty: item.quantity || 0,
              stockQty: Number(partSnap.data().stockQty || 0),
            });
          }
        }

        for (const part of partReads) {
          transaction.update(part.partRef, {
            stockQty: part.stockQty - part.qty,
            updatedAt: serverTimestamp(),
          });
        }
        transaction.update(purchaseRef, {
          status: "CANCELLED",
          isReceived: false,
          updatedAt: serverTimestamp(),
          cancelledAt: serverTimestamp(),
        });
        if (claimSnap.exists() && claimSnap.data().status !== "APPROVED") {
          transaction.update(claimRef, {
            status: "REJECTED",
            rejectReason: "ออฟฟิศยกเลิกเอกสาร",
            updatedAt: serverTimestamp(),
          });
        }
      });
      toast({ title: "ยกเลิกเอกสารแล้ว", description: docToCancel.docNo });
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : "ยกเลิกไม่สำเร็จ";
      toast({ variant: "destructive", title: "ยกเลิกไม่สำเร็จ", description: message });
    } finally {
      setIsCancelling(false);
      setDocToCancel(null);
    }
  };

  return (
    <TooltipProvider>
      <PageHeader title="รายการซื้อสินค้า/บริการ" description="สร้างและจัดการเอกสารการจัดซื้อและงานจ้าง">
        <Button onClick={() => setIsCreateDialogOpen(true)}>
          <PlusCircle className="mr-2 h-4 w-4" />
          สร้างรายการซื้อใหม่
        </Button>
      </PageHeader>

      <Card>
        <CardContent className="pt-6 space-y-4">
          <div className="flex justify-end gap-2">
            <div className="rounded-md border bg-background px-4 py-2 min-w-[160px] text-right">
              <div className="text-[11px] text-muted-foreground">ยอดก่อนภาษี</div>
              <div className="text-sm font-bold">{formatCurrency(totals.net)}</div>
            </div>
            <div className="rounded-md border bg-background px-4 py-2 min-w-[120px] text-right">
              <div className="text-[11px] text-muted-foreground">ภาษี</div>
              <div className="text-sm font-bold">{formatCurrency(totals.vat)}</div>
            </div>
            <div className="rounded-md border bg-background px-4 py-2 min-w-[160px] text-right">
              <div className="text-[11px] text-muted-foreground">ยอดรวม</div>
              <div className="text-sm font-bold">{formatCurrency(totals.grand)}</div>
            </div>
          </div>
          <div className="flex flex-col sm:flex-row gap-4">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="ค้นหาจากเลขที่เอกสาร, ชื่อร้านค้า, เลขที่บิล..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="pl-10"
              />
            </div>
            <Select value={monthFilter} onValueChange={setMonthFilter}>
              <SelectTrigger className="w-full sm:w-[180px]">
                <div className="flex items-center gap-2">
                  <Filter className="h-4 w-4 text-muted-foreground" />
                  <SelectValue placeholder="เดือน..." />
                </div>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">ทุกเดือน</SelectItem>
                {availableMonths.map((m) => (
                  <SelectItem key={m} value={m}>{m}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="w-full sm:w-[200px]">
                <div className="flex items-center gap-2">
                  <Filter className="h-4 w-4 text-muted-foreground" />
                  <SelectValue placeholder="กรองตามสถานะ..." />
                </div>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">ทุกสถานะ</SelectItem>
                <SelectItem value="DRAFT">ฉบับร่าง</SelectItem>
                <SelectItem value="PENDING_REVIEW">รอตรวจสอบ</SelectItem>
                <SelectItem value="REJECTED">ตีกลับแก้ไข</SelectItem>
                <SelectItem value="APPROVED">อนุมัติแล้ว</SelectItem>
                <SelectItem value="UNPAID">รอชำระเงิน</SelectItem>
                <SelectItem value="PAID">จ่ายแล้ว</SelectItem>
                <SelectItem value="CANCELLED">ยกเลิก</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {actionableOutsideView.length > 0 && (
            <div className="rounded-md border border-amber-200 bg-amber-50/70">
              <div className="px-4 py-3">
                <div className="text-sm font-semibold text-amber-950">รายการที่ต้องแก้ไข ({actionableOutsideView.length})</div>
                <p className="text-xs text-amber-900/80 mt-0.5">
                  ฉบับร่าง ตีกลับ และรอตรวจสอบ ที่วันที่ในบิลไม่ได้อยู่ในเดือนที่เลือก จึงไม่แสดงในตารางด้านล่าง
                </p>
              </div>
              <div className={cn("border-t border-amber-200 max-h-80 overflow-auto", LIST_ROW_STANDARD_CLASS, "[&_td]:whitespace-nowrap")}>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>วันที่ในบิล</TableHead>
                      <TableHead>เลขที่เอกสาร</TableHead>
                      <TableHead>ร้านค้า</TableHead>
                      <TableHead>เลขที่บิล</TableHead>
                      <TableHead>สถานะ</TableHead>
                      <TableHead className="text-right">ยอดรวม</TableHead>
                      <TableHead className="text-right">จัดการ</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {actionableOutsideView.map((purchaseDoc) => {
                      const statusInfo = getStatusDisplay(purchaseDoc.status);
                      const canEdit = ["DRAFT", "REJECTED", "PENDING_REVIEW"].includes(purchaseDoc.status);
                      return (
                        <TableRow key={purchaseDoc.id}>
                          <TableCell>{purchaseDoc.docDate ? safeFormat(new Date(normalizeGregorianDateOnlyString(purchaseDoc.docDate)), APP_DATE_FORMAT) : "-"}</TableCell>
                          <TableCell className="font-medium">{purchaseDoc.docNo}</TableCell>
                          <TableCell>{purchaseDoc.vendorSnapshot?.shortName || purchaseDoc.vendorSnapshot?.companyName || "-"}</TableCell>
                          <TableCell>{purchaseDoc.invoiceNo}</TableCell>
                          <TableCell>
                            <Badge variant={statusInfo.variant} className="h-4 px-1.5 text-[10px] leading-none">{statusInfo.label}</Badge>
                          </TableCell>
                          <TableCell className="text-right">{formatCurrency(purchaseDoc.grandTotal)}</TableCell>
                          <TableCell className="text-right">
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button variant="ghost" size="icon" className="h-6 w-6"><MoreHorizontal className="h-4 w-4"/></Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end">
                                <DropdownMenuItem asChild>
                                  <Link href={`/app/office/parts/purchases/${purchaseDoc.id}`}><Eye className="mr-2 h-4 w-4"/> ดูรายละเอียด</Link>
                                </DropdownMenuItem>
                                {canEdit && (
                                  <DropdownMenuItem asChild>
                                    <Link href={isPurchaseDocServiceLike(purchaseDoc) ? `/app/office/parts/purchases/service/new?editDocId=${purchaseDoc.id}` : `/app/office/parts/purchases/new?editDocId=${purchaseDoc.id}`}><Edit className="mr-2 h-4 w-4"/> แก้ไข</Link>
                                  </DropdownMenuItem>
                                )}
                                {canCancelPurchase(purchaseDoc.status) && (
                                  <>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem className="text-destructive focus:text-destructive" onClick={() => setDocToCancel(purchaseDoc)}>
                                      <Ban className="mr-2 h-4 w-4"/> ยกเลิก
                                    </DropdownMenuItem>
                                  </>
                                )}
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            </div>
          )}

          <div className={cn("border rounded-md", LIST_ROW_STANDARD_CLASS, "[&_td]:whitespace-nowrap")}>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>วันที่</TableHead>
                  <TableHead>เลขที่เอกสาร</TableHead>
                  <TableHead>ร้านค้า</TableHead>
                  <TableHead>เลขที่บิล</TableHead>
                  <TableHead>สถานะ</TableHead>
                  <TableHead className="text-right">ยอดก่อนภาษี</TableHead>
                  <TableHead className="text-right">ภาษี</TableHead>
                  <TableHead className="text-right">ยอดรวม</TableHead>
                  <TableHead className="text-right">จัดการ</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {listLoading ? (
                  <TableRow><TableCell colSpan={9} className="h-24 text-center"><Loader2 className="mx-auto animate-spin" /></TableCell></TableRow>
                ) : filteredDocs.length > 0 ? (
                  filteredDocs.map(purchaseDoc => {
                    const statusInfo = getStatusDisplay(purchaseDoc.status);
                    const canEdit = ['DRAFT', 'REJECTED', 'PENDING_REVIEW'].includes(purchaseDoc.status);
                    const canDelete = isAdmin && ['DRAFT', 'REJECTED', 'CANCELLED', 'PENDING_REVIEW'].includes(purchaseDoc.status);

                    return (
                      <TableRow key={purchaseDoc.id}>
                        <TableCell>{safeFormat(new Date(purchaseDoc.docDate), APP_DATE_FORMAT)}</TableCell>
                        <TableCell className="font-medium">{purchaseDoc.docNo}</TableCell>
                        <TableCell>{purchaseDoc.vendorSnapshot.shortName}</TableCell>
                        <TableCell>{purchaseDoc.invoiceNo}</TableCell>
                        <TableCell>
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <Badge variant={statusInfo.variant} className="cursor-help h-4 px-1.5 text-[10px] leading-none">
                                {statusInfo.label}
                              </Badge>
                            </TooltipTrigger>
                            {statusInfo.description && (
                              <TooltipContent>
                                <p>{statusInfo.description}</p>
                              </TooltipContent>
                            )}
                          </Tooltip>
                        </TableCell>
                        <TableCell className="text-right">{formatCurrency(purchaseDoc.net)}</TableCell>
                        <TableCell className="text-right">{purchaseDoc.withTax && purchaseDoc.vatAmount > 0 ? formatCurrency(purchaseDoc.vatAmount) : ""}</TableCell>
                        <TableCell className="text-right">{formatCurrency(purchaseDoc.grandTotal)}</TableCell>
                        <TableCell className="text-right">
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <Button variant="ghost" size="icon" className="h-6 w-6"><MoreHorizontal className="h-4 w-4"/></Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              <DropdownMenuItem asChild>
                                  <Link href={`/app/office/parts/purchases/${purchaseDoc.id}`}><Eye className="mr-2 h-4 w-4"/> ดูรายละเอียด</Link>
                              </DropdownMenuItem>
                              
                              {canEdit && (
                                <DropdownMenuItem asChild>
                                    <Link href={isPurchaseDocServiceLike(purchaseDoc) ? `/app/office/parts/purchases/service/new?editDocId=${purchaseDoc.id}` : `/app/office/parts/purchases/new?editDocId=${purchaseDoc.id}`}><Edit className="mr-2 h-4 w-4"/> แก้ไข</Link>
                                </DropdownMenuItem>
                              )}

                              {canCancelPurchase(purchaseDoc.status) && (
                                <DropdownMenuItem className="text-destructive focus:text-destructive" onClick={() => setDocToCancel(purchaseDoc)}>
                                    <Ban className="mr-2 h-4 w-4"/> ยกเลิก
                                </DropdownMenuItem>
                              )}

                              {canDelete && (
                                <>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem className="text-destructive focus:text-destructive" onClick={() => setDocToDelete(purchaseDoc)}>
                                        <Trash2 className="mr-2 h-4 w-4"/> ลบเอกสาร
                                    </DropdownMenuItem>
                                </>
                              )}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </TableCell>
                      </TableRow>
                    )
                  })
                ) : (
                  <TableRow><TableCell colSpan={9} className="h-24 text-center">ไม่พบเอกสารจัดซื้อ</TableCell></TableRow>
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      {/* Creation Type Selection Dialog */}
      <Dialog open={isCreateDialogOpen} onOpenChange={setIsCreateDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>เลือกประเภทรายการซื้อ</DialogTitle>
            <DialogDescription>คุณต้องการสร้างรายการซื้อสินค้า หรือรายการซื้องานบริการ (งานจ้าง)?</DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-1 gap-4 py-4">
            <Button 
              size="lg" 
              className="h-20 flex flex-col items-center justify-center gap-2"
              onClick={() => {
                setIsCreateDialogOpen(false);
                router.push("/app/office/parts/purchases/new");
              }}
            >
              <Package className="h-6 w-6" />
              <div className="flex flex-col">
                <span className="font-bold">สร้างรายการซื้อสินค้า</span>
                <span className="text-[10px] font-normal opacity-80">อะไหล่, วัสดุสิ้นเปลือง (ตัดเข้าสต็อก)</span>
              </div>
            </Button>
            <Button 
              size="lg" 
              variant="outline"
              className="h-20 flex flex-col items-center justify-center gap-2 border-primary text-primary hover:bg-primary/5"
              onClick={() => {
                setIsCreateDialogOpen(false);
                router.push("/app/office/parts/purchases/service/new");
              }}
            >
              <Wrench className="h-6 w-6" />
              <div className="flex flex-col">
                <span className="font-bold">สร้างรายการซื้องานบริการ (งานจ้าง)</span>
                <span className="text-[10px] font-normal opacity-80">งานโรงกลึง, ค่าจ้างภายนอก, อื่นๆ (ไม่ตัดสต็อก)</span>
              </div>
            </Button>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setIsCreateDialogOpen(false)}>ยกเลิก</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!docToCancel} onOpenChange={(open) => !open && !isCancelling && setDocToCancel(null)}>
          <AlertDialogContent>
              <AlertDialogHeader>
                  <AlertDialogTitle>ยกเลิกเอกสาร {docToCancel?.docNo}?</AlertDialogTitle>
                  <AlertDialogDescription>
                      สถานะจะเปลี่ยนเป็นยกเลิก ถ้าเคยรับอะไหล่เข้าสต็อก ระบบจะตัดจำนวนกลับ และปิดคิวที่ส่งให้บัญชีตรวจสอบ
                  </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                  <AlertDialogCancel disabled={isCancelling}>ไม่ยกเลิก</AlertDialogCancel>
                  <AlertDialogAction onClick={handleCancel} disabled={isCancelling} className="bg-destructive hover:bg-destructive/90">
                      {isCancelling && <Loader2 className="mr-2 h-4 w-4 animate-spin"/>} ยกเลิกเอกสาร
                  </AlertDialogAction>
              </AlertDialogFooter>
          </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={!!docToDelete} onOpenChange={(open) => !open && setDocToDelete(null)}>
          <AlertDialogContent>
              <AlertDialogHeader>
                  <AlertDialogTitle>ยืนยันการลบเอกสาร?</AlertDialogTitle>
                  <AlertDialogDescription>
                      คุณกำลังจะลบเอกสารเลขที่ {docToDelete?.docNo} ข้อมูลนี้จะหายไปจากฐานข้อมูลถาวร
                  </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                  <AlertDialogCancel disabled={isDeleting}>ยกเลิก</AlertDialogCancel>
                  <AlertDialogAction onClick={handleDelete} disabled={isDeleting} className="bg-destructive hover:bg-destructive/90">
                      {isDeleting && <Loader2 className="mr-2 h-4 w-4 animate-spin"/>} ลบข้อมูล
                  </AlertDialogAction>
              </AlertDialogFooter>
          </AlertDialogContent>
      </AlertDialog>
    </TooltipProvider>
  );
}
