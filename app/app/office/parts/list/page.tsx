"use client";

import { useState, useMemo, useEffect, useRef } from "react";
import { collection, query, orderBy, onSnapshot, addDoc, deleteDoc, doc, serverTimestamp, updateDoc, where, getDocs, runTransaction } from "firebase/firestore";
import { ref, uploadBytes, getDownloadURL } from "firebase/storage";
import { useFirebase, useCollection } from "@/firebase";
import { storageFileUrl } from "@/firebase/location";
import { useAuth } from "@/context/auth-context";
import { useToast } from "@/hooks/use-toast";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { BrowserMultiFormatReader } from '@zxing/browser';

import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage, FormDescription } from "@/components/ui/form";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Loader2, PlusCircle, Search, Edit, Trash2, Camera, X, Save, Box, MapPin, ImageIcon, Info, ScanBarcode, AlertCircle, MoreHorizontal, Eye, RefreshCw, TrendingUp, TrendingDown, Filter, ChevronsUpDown, QrCode, Barcode, ZoomIn } from "lucide-react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Checkbox } from "@/components/ui/checkbox";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import Image from "next/image";
import type { Part, PartCategory, PartLocation, StockActivity } from "@/lib/types";
import type { WithId } from "@/firebase";
import { cn, sanitizeForFirestore } from "@/lib/utils";
import { LIST_ROW_TWO_LINE_CLASS } from "@/lib/list-row-density";
import { compressImageIfNeeded, imageUploadMetadata } from "@/lib/image-compress";

const partSchema = z.object({
  code: z.string().min(1, "กรุณากรอกหรัสอะไหล่"),
  name: z.string().min(1, "กรุณากรอกชื่ออะไหล่"),
  categoryId: z.string().min(1, "กรุณาเลือกหมวดหมู่"),
  sellingPrice: z.coerce.number().min(0, "ห้ามติดลบ"),
  stockQty: z.coerce.number().min(0, "ห้ามติดลบ"),
  costPrice: z.coerce.number().min(0, "ห้ามติดลบ").default(0),
  minStock: z.coerce.number().min(0, "ห้ามติดลบ").default(0),
  isOrderRequired: z.boolean().default(true),
  location: z.string().optional().default(""),
  details: z.string().optional().default(""),
});

type PartFormData = z.infer<typeof partSchema>;

const adjustStockSchema = z.object({
  type: z.enum(["ADJUST_ADD", "ADJUST_REMOVE"]),
  diffQty: z.coerce.number().min(0.01, "ต้องระบุจำนวนที่ต้องการปรับปรุง"),
  notes: z.string().min(1, "กรุณาระบุเหตุผลในการปรับปรุงยอดสต็อก"),
});

type AdjustStockFormData = z.infer<typeof adjustStockSchema>;

export default function PartsInventoryPage() {
  const { db, storage } = useFirebase();
  const { profile } = useAuth();
  const { toast } = useToast();

  const [parts, setParts] = useState<WithId<Part>[]>([]);
  const [categories, setCategories] = useState<WithId<PartCategory>[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState("");
  
  const [categoryFilter, setCategoryFilter] = useState("ALL");
  const [locationFilter, setLocationFilter] = useState("ALL");

  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [editingPart, setEditingPart] = useState<WithId<Part> | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isCompressing, setIsCompressing] = useState(false);
  const [partToDelete, setPartToDelete] = useState<WithId<Part> | null>(null);

  const [isAdjustingStock, setIsAdjustingStock] = useState(false);
  const [isAdjustmentSubmitting, setIsAdjustmentSubmitting] = useState(false);

  const [locationSearch, setLocationSearch] = useState("");
  const [isLocationPopoverOpen, setIsLocationPopoverOpen] = useState(false);

  const [photo, setPhoto] = useState<File | null>(null);
  const [photoPreview, setPhotoPreview] = useState<string | null>(null);
  const [zoomedImageUrl, setZoomedImageUrl] = useState<string | null>(null);
  
  const [codeType, setCodeType] = useState<"BARCODE" | "QRCODE">("BARCODE");
  
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);

  const [isScannerOpen, setIsScannerOpen] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const scannerControlsRef = useRef<any>(null);

  const [isSearchScannerOpen, setIsSearchScannerOpen] = useState(false);
  const searchVideoRef = useRef<HTMLVideoElement>(null);
  const searchScannerControlsRef = useRef<any>(null);

  const locationsQuery = useMemo(() => 
    db ? query(collection(db, "partLocations"), orderBy("name", "asc")) : null
  , [db]);
  const { data: locations } = useCollection<PartLocation>(locationsQuery);

  const canManage = profile?.role === 'ADMIN' || profile?.role === 'MANAGER' || profile?.department === 'PURCHASING' || profile?.department === 'OFFICE';

  const form = useForm<PartFormData>({
    resolver: zodResolver(partSchema),
    defaultValues: {
      code: "",
      name: "",
      categoryId: "",
      sellingPrice: 0,
      stockQty: 0,
      costPrice: 0,
      minStock: 0,
      isOrderRequired: true,
      location: "",
      details: "",
    },
  });

  const adjustForm = useForm<AdjustStockFormData>({
    resolver: zodResolver(adjustStockSchema),
    defaultValues: {
      type: "ADJUST_ADD",
      diffQty: 0,
      notes: "",
    },
  });

  const watchedCode = form.watch("code");
  const watchedLocation = form.watch("location");
  const watchedMinStock = form.watch("minStock");

  const selectedLocationZone = useMemo(() => {
    if (!watchedLocation || !locations) return "";
    const found = locations.find(l => l.name.toLowerCase() === watchedLocation.toLowerCase().trim());
    return found?.zone || "";
  }, [watchedLocation, locations]);

  useEffect(() => {
    if (!db) return;
    const unsubParts = onSnapshot(query(collection(db, "parts"), orderBy("createdAt", "desc")), (snap) => {
      setParts(snap.docs.map(d => ({ id: d.id, ...d.data() } as WithId<Part>)));
      setLoading(false);
    }, (error) => {
      console.error("Error loading parts:", error);
      setLoading(false);
    });
    const unsubCats = onSnapshot(query(collection(db, "partCategories"), orderBy("name", "asc")), (snap) => {
      setCategories(snap.docs.map(d => ({ id: d.id, ...d.data() } as WithId<PartCategory>)));
    });
    return () => { unsubParts(); unsubCats(); };
  }, [db]);

  useEffect(() => {
    if (editingPart) {
      form.reset({
        code: editingPart.code,
        name: editingPart.name,
        categoryId: editingPart.categoryId,
        sellingPrice: editingPart.sellingPrice,
        stockQty: editingPart.stockQty,
        costPrice: editingPart.costPrice || 0,
        minStock: editingPart.minStock || 0,
        isOrderRequired: editingPart.isOrderRequired ?? true,
        location: editingPart.location || "",
        details: editingPart.details || "",
      });
      setPhotoPreview(editingPart.imageUrl || null);
    } else {
      form.reset({ code: "", name: "", categoryId: "", sellingPrice: 0, stockQty: 0, costPrice: 0, minStock: 0, isOrderRequired: true, location: "", details: "" });
      setPhotoPreview(null);
      setPhoto(null);
    }
  }, [editingPart, isDialogOpen, form]);

  const startScanner = async () => {
    setIsScannerOpen(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
      const reader = new BrowserMultiFormatReader();
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        const controls = await reader.decodeFromVideoElement(videoRef.current, (result) => {
          if (result) {
            form.setValue("code", result.getText());
            toast({ title: "สแกนสำเร็จ", description: `รหัส: ${result.getText()}` });
            stopScanner();
          }
        });
        scannerControlsRef.current = controls;
      }
    } catch (error) {
      toast({ variant: "destructive", title: "ไม่สามารถเปิดกล้องได้" });
    }
  };

  const stopScanner = () => {
    if (scannerControlsRef.current) scannerControlsRef.current.stop();
    if (videoRef.current?.srcObject) {
      const stream = videoRef.current.srcObject as MediaStream;
      stream.getTracks().forEach(track => track.stop());
      videoRef.current.srcObject = null;
    }
    setIsScannerOpen(false);
  };

  const startSearchScanner = async () => {
    setIsSearchScannerOpen(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
      const reader = new BrowserMultiFormatReader();
      if (searchVideoRef.current) {
        searchVideoRef.current.srcObject = stream;
        const controls = await reader.decodeFromVideoElement(searchVideoRef.current, (result) => {
          if (result) {
            setSearchTerm(result.getText());
            stopSearchScanner();
          }
        });
        searchScannerControlsRef.current = controls;
      }
    } catch (error) {
      toast({ variant: "destructive", title: "ไม่สามารถเปิดกล้องได้" });
    }
  };

  const stopSearchScanner = () => {
    if (searchScannerControlsRef.current) searchScannerControlsRef.current.stop();
    if (searchVideoRef.current?.srcObject) {
      const stream = searchVideoRef.current.srcObject as MediaStream;
      stream.getTracks().forEach(track => track.stop());
      searchVideoRef.current.srcObject = null;
    }
    setIsSearchScannerOpen(false);
  };

  const handlePhotoChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      setIsCompressing(true);
      try {
        const processed = await compressImageIfNeeded(file);
        setPhoto(processed);
        setPhotoPreview(URL.createObjectURL(processed));
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "เกิดข้อผิดพลาดในการจัดการรูปภาพ";
        toast({ variant: "destructive", title: "จัดการรูปไม่สำเร็จ", description: message });
      } finally {
        setIsCompressing(false);
        e.target.value = '';
      }
    }
  };

  const handleRemovePhoto = () => {
    if (photoPreview && photo) URL.revokeObjectURL(photoPreview);
    setPhoto(null);
    setPhotoPreview(null);
  };

  const onSubmit = async (values: PartFormData) => {
    if (!db || !profile || !storage) return;
    setIsSubmitting(true);

    try {
      // Check for duplicate code if changed
      if (!editingPart || values.code !== editingPart.code) {
        const q = query(collection(db, "parts"), where("code", "==", values.code.trim()));
        const snap = await getDocs(q);
        const duplicate = snap.docs.find(d => d.id !== editingPart?.id);
        if (duplicate) {
          toast({ variant: "destructive", title: "รหัสสินค้าซ้ำ", description: `รหัส ${values.code} ถูกใช้ไปแล้วในระบบโดย: ${duplicate.data().name}` });
          setIsSubmitting(false);
          return;
        }
      }

      let finalImageUrl = "";
      if (photo) {
        const photoRef = ref(storage, `parts/${Date.now()}-${photo.name}`);
        await uploadBytes(photoRef, photo, imageUploadMetadata(photo));
        finalImageUrl = await getDownloadURL(photoRef);
      } else if (photoPreview) {
        finalImageUrl = editingPart?.imageUrl || "";
      }

      const category = categories.find(c => c.id === values.categoryId);
      const partData: any = {
        name: values.name,
        code: values.code.trim(),
        categoryId: values.categoryId,
        categoryNameSnapshot: category?.name || "",
        sellingPrice: values.sellingPrice,
        costPrice: values.costPrice,
        stockQty: values.stockQty,
        minStock: values.minStock,
        isOrderRequired: values.minStock === 0 ? values.isOrderRequired : true,
        location: values.location || "",
        details: values.details || "",
        imageUrl: finalImageUrl,
        updatedAt: serverTimestamp(),
        createdByUid: profile.uid,
        createdByName: profile.displayName,
      };

      if (editingPart) {
        const partRef = doc(db, "parts", editingPart.id);
        delete partData.stockQty; // Cannot edit qty directly in edit mode
        await updateDoc(partRef, sanitizeForFirestore(partData));
        toast({ title: "อัปเดตข้อมูลสำเร็จ" });
        setIsDialogOpen(false);
      } else {
        const finalData = { ...sanitizeForFirestore(partData), createdAt: serverTimestamp() };
        await addDoc(collection(db, "parts"), finalData);
        toast({ title: "เพิ่มอะไหล่ใหม่สำเร็จ" });
        setIsDialogOpen(false);
      }
    } catch (e: any) {
      toast({ variant: "destructive", title: "ผิดพลาด", description: e.message });
    } finally {
      setIsSubmitting(false);
    }
  };

  const onAdjustStock = async (values: AdjustStockFormData) => {
    if (!db || !profile || !editingPart) return;
    setIsAdjustmentSubmitting(true);
    try {
      await runTransaction(db, async (transaction) => {
        const partRef = doc(db, "parts", editingPart.id);
        const partSnap = await transaction.get(partRef);
        if (!partSnap.exists()) throw new Error("ไม่พบรายการอะไหล่ในระบบ");
        const currentQty = partSnap.data().stockQty || 0;
        const diff = values.type === "ADJUST_ADD" ? values.diffQty : -values.diffQty;
        const newQty = currentQty + diff;
        if (newQty < 0) throw new Error("สต็อกคงเหลือห้ามติดลบ");
        
        transaction.update(partRef, { stockQty: newQty, updatedAt: serverTimestamp() });
        
        const activityRef = doc(collection(db, "stockActivities"));
        transaction.set(activityRef, sanitizeForFirestore({
          partId: editingPart.id,
          partCode: editingPart.code,
          partName: editingPart.name,
          type: values.type,
          diffQty: values.diffQty,
          beforeQty: currentQty,
          afterQty: newQty,
          notes: values.notes,
          createdByUid: profile.uid,
          createdByName: profile.displayName,
          createdAt: serverTimestamp(),
        }));
      });
      toast({ title: "ปรับปรุงสต็อกสำเร็จ" });
      setIsAdjustingStock(false);
      adjustForm.reset();
    } catch (e: any) {
      toast({ variant: "destructive", title: "ล้มเหลว", description: e.message });
    } finally {
      setIsAdjustmentSubmitting(false);
    }
  };

  const confirmDelete = async () => {
    if (!db || !partToDelete) return;
    try {
      await deleteDoc(doc(db, "parts", partToDelete.id));
      toast({ title: "ลบข้อมูลสำเร็จ" });
    } catch (e: any) {
      toast({ variant: "destructive", title: "ลบไม่สำเร็จ", description: e.message });
    } finally {
      setPartToDelete(null);
    }
  };

  const filteredParts = useMemo(() => {
    let result = [...parts];

    if (categoryFilter !== "ALL") {
      result = result.filter(p => p.categoryId === categoryFilter);
    }

    if (locationFilter !== "ALL") {
      result = result.filter(p => p.location === locationFilter);
    }

    if (searchTerm) {
      const q = searchTerm.toLowerCase();
      result = result.filter(p => 
        p.name.toLowerCase().includes(q) || 
        p.code.toLowerCase().includes(q) || 
        p.categoryNameSnapshot.toLowerCase().includes(q)
      );
    }
    return result;
  }, [parts, searchTerm, categoryFilter, locationFilter]);

  const filteredLocationOptions = useMemo(() => {
    if (!locations) return [];
    if (!locationSearch) return locations;
    return locations.filter(l => l.name.toLowerCase().includes(locationSearch.toLowerCase()));
  }, [locations, locationSearch]);

  const isEditingMode = !!editingPart;
  const equalColClass = "w-[100px] min-w-[100px] max-w-[100px] px-2 whitespace-nowrap overflow-hidden";
  const equalHeadClass = `${equalColClass} text-xs font-semibold`;

  return (
    <div className="space-y-6">
      <PageHeader title="รายการและสต๊อคสินค้า" description="จัดการฐานข้อมูลอะไหล่ สต็อก และราคาทั้งหมด">
        {canManage && <Button onClick={() => { setEditingPart(null); setIsDialogOpen(true); }}><PlusCircle className="mr-2 h-4 w-4" /> เพิ่มอะไหล่ใหม่</Button>}
      </PageHeader>

      <Card>
        <CardHeader>
          <div className="flex flex-col sm:flex-row gap-4 w-full">
            <div className="flex gap-2 flex-1 max-w-md">
              <div className="relative flex-1">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input placeholder="ค้นหาตามชื่อ หรือรหัส..." className="pl-10" value={searchTerm} onChange={e => setSearchTerm(e.target.value)} />
              </div>
              <Button variant="secondary" size="icon" onClick={startSearchScanner}><ScanBarcode className="h-5 w-5" /></Button>
            </div>
            
            <div className="flex flex-wrap gap-2">
              <Select value={categoryFilter} onValueChange={setCategoryFilter}>
                <SelectTrigger className="w-[180px]">
                  <div className="flex items-center gap-2">
                    <Filter className="h-3.5 w-3.5 text-muted-foreground" />
                    <SelectValue placeholder="หมวดหมู่ทั้งหมด" />
                  </div>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">หมวดหมู่ทั้งหมด</SelectItem>
                  {categories.map(cat => (
                    <SelectItem key={cat.id} value={cat.id}>{cat.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>

              <Select value={locationFilter} onValueChange={setLocationFilter}>
                <SelectTrigger className="w-[180px]">
                  <div className="flex items-center gap-2">
                    <MapPin className="h-3.5 w-3.5 text-muted-foreground" />
                    <SelectValue placeholder="ชั้นวางทั้งหมด" />
                  </div>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">ชั้นวางทั้งหมด</SelectItem>
                  {locations?.map(loc => (
                    <SelectItem key={loc.id} value={loc.name}>{loc.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <div className={cn("border rounded-md overflow-x-auto", LIST_ROW_TWO_LINE_CLASS)}>
            <Table className="table-fixed w-full min-w-[980px]">
              <colgroup>
                <col className="w-20" />
                <col />
                <col span={7} className="w-[100px]" />
              </colgroup>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-20">รูป</TableHead>
                  <TableHead>รหัส / ชื่อสินค้า</TableHead>
                  <TableHead className={`${equalHeadClass} text-center`}>หมวดหมู่</TableHead>
                  <TableHead className={`${equalHeadClass} text-right`}>ราคาทุน</TableHead>
                  <TableHead className={`${equalHeadClass} text-right`}>ราคาขาย</TableHead>
                  <TableHead className={`${equalHeadClass} text-right`}>สต็อก</TableHead>
                  <TableHead className={`${equalHeadClass} text-right`}>Min Stock</TableHead>
                  <TableHead className={`${equalHeadClass} text-center`}>ตำแหน่ง</TableHead>
                  <TableHead className={`${equalHeadClass} text-center`}>จัดการ</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {loading ? <TableRow><TableCell colSpan={9} className="h-24 text-center"><Loader2 className="animate-spin mx-auto text-primary" /></TableCell></TableRow>
                : filteredParts.length > 0 ? filteredParts.map(part => (
                    <TableRow key={part.id}>
                      <TableCell>
                        <div className="relative w-10 h-10 rounded border bg-muted overflow-hidden">
                          {part.imageUrl ? (
                            <>
                              <Image src={storageFileUrl(part.imageUrl)} alt={part.name} fill className="object-cover" />
                              <button
                                type="button"
                                className="absolute inset-0 cursor-zoom-in"
                                onClick={() => setZoomedImageUrl(storageFileUrl(part.imageUrl!))}
                                aria-label={`ขยายรูป ${part.name}`}
                              />
                            </>
                          ) : (
                            <Box className="w-5 h-5 m-2.5 text-muted-foreground/30" />
                          )}
                        </div>
                      </TableCell>
                      <TableCell>
                        <p className="font-bold text-sm font-mono leading-tight">{part.code}</p>
                        <p className="text-xs text-muted-foreground leading-tight line-clamp-1 mt-0.5">{part.name}</p>
                      </TableCell>
                      <TableCell className={`${equalColClass} text-center`}>
                        <Badge
                          variant="outline"
                          className="max-w-full truncate text-[10px] font-normal"
                          title={part.categoryNameSnapshot}
                        >
                          {part.categoryNameSnapshot}
                        </Badge>
                      </TableCell>
                      <TableCell className={`${equalColClass} text-right font-mono text-xs text-muted-foreground`}>฿{(part.costPrice || 0).toLocaleString()}</TableCell>
                      <TableCell className={`${equalColClass} text-right font-bold text-primary text-sm`}>฿{part.sellingPrice.toLocaleString()}</TableCell>
                      <TableCell className={`${equalColClass} text-right`}>
                        <Badge variant={part.stockQty <= (part.minStock || 0) ? "destructive" : "secondary"}>
                          {part.stockQty}
                        </Badge>
                      </TableCell>
                      <TableCell className={`${equalColClass} text-right font-mono text-xs`}>
                        {part.minStock ?? 0}
                      </TableCell>
                      <TableCell className={`${equalColClass} text-center text-xs`}>
                        <div className="flex items-center justify-center gap-1 truncate" title={part.location || "-"}>
                          <MapPin className="h-3 w-3 shrink-0" />
                          <span className="truncate">{part.location || "-"}</span>
                        </div>
                      </TableCell>
                      <TableCell className={`${equalColClass} text-center`}>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" className="h-8 w-8"><MoreHorizontal className="h-4 w-4" /></Button></DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem onClick={() => { setEditingPart(part); setIsDialogOpen(true); }}><Eye className="mr-2 h-4 w-4" /> ดู/แก้ไข</DropdownMenuItem>
                            {profile?.role === 'ADMIN' && (<><DropdownMenuSeparator /><DropdownMenuItem onClick={() => setPartToDelete(part)} className="text-destructive"><Trash2 className="mr-2 h-4 w-4" /> ลบ</DropdownMenuItem></>)}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </TableCell>
                    </TableRow>
                  )) : <TableRow><TableCell colSpan={9} className="h-24 text-center text-muted-foreground italic">ไม่พบรายการอะไหล่</TableCell></TableRow>}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      <Dialog open={isDialogOpen} onOpenChange={setIsDialogOpen}>
        <DialogContent className="sm:max-w-[700px] max-h-[95vh] overflow-y-auto p-0 flex flex-col">
          <DialogHeader className="p-6 pb-2 shrink-0"><DialogTitle>{isEditingMode ? "รายละเอียดและแก้ไขอะไหล่" : "เพิ่มอะไหล่ใหม่เข้าระบบ"}</DialogTitle></DialogHeader>
          <Form {...form}>
            <form onSubmit={form.handleSubmit(data => onSubmit(data))} className="space-y-6 p-6 pt-2">
              <div className="grid grid-cols-1 md:grid-cols-5 gap-6">
                <div className="md:col-span-2 space-y-4">
                  <div className="flex flex-col items-center justify-center p-4 border-2 border-dashed rounded-lg bg-muted/20 gap-4">
                    <div className="relative w-full aspect-square border rounded-md overflow-hidden bg-background shadow-inner group">
                      {photoPreview ? (
                        <>
                          <Image src={storageFileUrl(photoPreview)} alt="Preview" fill className="object-cover" />
                          <button
                            type="button"
                            className="absolute inset-0 z-[1] cursor-zoom-in flex items-center justify-center bg-black/0 hover:bg-black/25 transition-colors"
                            onClick={() => setZoomedImageUrl(storageFileUrl(photoPreview))}
                            aria-label="ขยายรูปภาพ"
                          >
                            <ZoomIn className="h-8 w-8 text-white opacity-0 group-hover:opacity-100 drop-shadow transition-opacity" />
                          </button>
                          <Button type="button" variant="destructive" size="icon" className="absolute top-1 right-1 z-10 h-6 w-6 rounded-full" onClick={handleRemovePhoto} disabled={isSubmitting || isCompressing}><X className="h-3 w-3" /></Button>
                        </>
                      ) : (
                        <div className="flex h-full items-center justify-center text-muted-foreground"><ImageIcon className="h-12 w-12 opacity-20" /></div>
                      )}
                    </div>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild><Button type="button" variant="outline" size="sm" className="w-full" disabled={isSubmitting || isCompressing}>{isCompressing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Camera className="mr-2 h-4 w-4" />} เลือกรูปภาพ</Button></DropdownMenuTrigger>
                      <DropdownMenuContent><DropdownMenuItem onClick={() => cameraInputRef.current?.click()}><Camera className="mr-2 h-4 w-4" /> กล้อง</DropdownMenuItem><DropdownMenuItem onClick={() => galleryInputRef.current?.click()}><ImageIcon className="mr-2 h-4 w-4" /> คลังรูป</DropdownMenuItem></DropdownMenuContent>
                    </DropdownMenu>
                    <input type="file" ref={cameraInputRef} className="hidden" accept="image/*" capture="environment" onChange={handlePhotoChange} />
                    <input type="file" ref={galleryInputRef} className="hidden" accept="image/*" onChange={handlePhotoChange} />
                  </div>
                  
                  <FormField name="code" control={form.control} render={({ field }) => (
                    <FormItem>
                      <FormLabel>รหัสสินค้า / Barcode / QR <span className="text-destructive">*</span></FormLabel>
                      <div className="flex gap-2">
                        <FormControl><Input placeholder="รหัสสินค้า..." {...field} disabled={isSubmitting} className="font-mono" /></FormControl>
                        <Button type="button" variant="secondary" size="icon" onClick={() => startScanner()} disabled={isSubmitting}><ScanBarcode className="h-5 w-5" /></Button>
                      </div>
                      
                      {(watchedCode) && (
                        <div className="mt-4 space-y-3 p-4 border rounded-xl bg-white shadow-sm">
                          <Tabs value={codeType} onValueChange={(v: any) => setCodeType(v)} className="w-full">
                            <TabsList className="grid grid-cols-2 h-8 w-full">
                              <TabsTrigger value="BARCODE" className="text-[10px] gap-1"><Barcode className="h-3 w-3" /> Barcode</TabsTrigger>
                              <TabsTrigger value="QRCODE" className="text-[10px] gap-1"><QrCode className="h-3 w-3" /> QR Code</TabsTrigger>
                            </TabsList>
                          </Tabs>
                          
                          <div className="flex items-center justify-center min-h-[80px] bg-white p-2">
                            {codeType === "BARCODE" ? (
                              <img 
                                src={`https://bwipjs-api.metafloor.com/?bcid=code128&text=${encodeURIComponent(watchedCode)}&scale=4&rotate=N&includetext&barheight=10&textsize=7`} 
                                alt="Barcode" 
                                className="max-w-full h-auto object-contain" 
                              />
                            ) : (
                              <img 
                                src={`https://api.qrserver.com/v1/create-qr-code/?size=150x150&data=${encodeURIComponent(watchedCode)}`} 
                                alt="QR Code" 
                                className="w-32 h-32 object-contain" 
                              />
                            )}
                          </div>
                        </div>
                      )}
                      <FormMessage />
                    </FormItem>
                  )} />
                </div>

                <div className="md:col-span-3 space-y-4">
                  <FormField name="name" control={form.control} render={({ field }) => (<FormItem><FormLabel>ชื่อรายการสินค้า <span className="text-destructive">*</span></FormLabel><FormControl><Input {...field} disabled={isSubmitting} /></FormControl><FormMessage /></FormItem>)} />
                  
                  <FormField name="categoryId" control={form.control} render={({ field }) => (
                    <FormItem>
                      <FormLabel>หมวดหมู่ <span className="text-destructive">*</span></FormLabel>
                      <Select onValueChange={field.onChange} value={field.value} disabled={isSubmitting}>
                        <FormControl><SelectTrigger><SelectValue placeholder="เลือกหมวดหมู่..." /></SelectTrigger></FormControl>
                        <SelectContent>{categories.map(c => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}</SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )} />

                  <div className="grid grid-cols-2 gap-4">
                    <FormField name="sellingPrice" control={form.control} render={({ field }) => (<FormItem><FormLabel className="text-primary font-bold">ราคาขาย (บาท) <span className="text-destructive">*</span></FormLabel><FormControl><Input type="number" step="0.01" {...field} disabled={isSubmitting} /></FormControl></FormItem>)} />
                    <FormField name="costPrice" control={form.control} render={({ field }) => (<FormItem><FormLabel>ราคาทุนเฉลี่ย</FormLabel><FormControl><Input type="number" step="0.01" {...field} value={field.value || ''} disabled={isSubmitting} /></FormControl></FormItem>)} />
                  </div>

                  <div className="grid grid-cols-2 gap-4">
                    <FormField name="stockQty" control={form.control} render={({ field }) => (
                      <FormItem>
                        <FormLabel>{isEditingMode ? "สต็อกปัจจุบัน" : "สต็อกเริ่มต้น"}</FormLabel>
                        <FormControl><Input type="number" {...field} disabled={isSubmitting || isEditingMode} className={cn(isEditingMode && "bg-muted font-bold")} /></FormControl>
                        {isEditingMode && <Button type="button" variant="outline" size="sm" className="h-7 text-[10px] w-full mt-1 border-dashed" onClick={() => setIsAdjustingStock(true)}><RefreshCw className="mr-1 h-3 w-3" /> ปรับปรุงยอด</Button>}
                      </FormItem>
                    )} />
                    <div className="space-y-4">
                      <FormField name="minStock" control={form.control} render={({ field }) => (
                        <FormItem>
                          <FormLabel>จำนวนสต็อกขั้นต่ำ (Min)</FormLabel>
                          <FormControl><Input type="number" {...field} disabled={isSubmitting} /></FormControl>
                          <FormDescription className="text-[10px]">ระบบจะเตือนเมื่อสินค้าใกล้หมด</FormDescription>
                        </FormItem>
                      )} />
                      
                      {watchedMinStock === 0 && (
                        <FormField control={form.control} name="isOrderRequired" render={({ field }) => (
                          <FormItem className="flex flex-row items-start space-x-3 space-y-0 rounded-md border p-3 bg-primary/5 animate-in fade-in duration-300">
                            <FormControl>
                              <Checkbox
                                checked={field.value}
                                onCheckedChange={field.onChange}
                                disabled={isSubmitting}
                              />
                            </FormControl>
                            <div className="space-y-1 leading-none">
                              <FormLabel className="text-xs font-bold text-primary cursor-pointer">จำเป็นต้องสั่งเมื่อของหมด</FormLabel>
                              <FormDescription className="text-[9px]">
                                หากไม่ติ๊ก สินค้าชิ้นนี้จะไม่ปรากฏในรายการที่ต้องเตรียมสั่งเมื่อยอดเป็น 0 ค่ะ
                              </FormDescription>
                            </div>
                          </FormItem>
                        )} />
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-12 gap-4 items-start">
                    <div className="col-span-5">
                      <FormField name="location" control={form.control} render={({ field }) => (
                        <FormItem className="flex flex-col">
                          <FormLabel>ชั้นจัดเก็บ</FormLabel>
                          <Popover open={isLocationPopoverOpen} onOpenChange={setIsLocationPopoverOpen}>
                            <PopoverTrigger asChild>
                              <FormControl>
                                <div className="relative">
                                  <Input
                                    placeholder="พิมพ์พิกัด..."
                                    {...field}
                                    autoComplete="off"
                                    onChange={(e) => {
                                      field.onChange(e.target.value);
                                      setLocationSearch(e.target.value);
                                      if (!isLocationPopoverOpen) setIsLocationPopoverOpen(true);
                                    }}
                                    onFocus={() => setIsLocationPopoverOpen(true)}
                                    disabled={isSubmitting}
                                    className="pr-8 h-9 text-xs"
                                  />
                                  <MapPin className="absolute right-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground opacity-50" />
                                </div>
                              </FormControl>
                            </PopoverTrigger>
                            <PopoverContent 
                              className="p-0 w-[var(--radix-popover-trigger-width)]" 
                              align="start"
                              onOpenAutoFocus={(e) => e.preventDefault()}
                            >
                              <ScrollArea className="h-60 border rounded-md shadow-md bg-popover">
                                <Button
                                  variant="ghost"
                                  type="button"
                                  onClick={() => { field.onChange(""); setIsLocationPopoverOpen(false); setLocationSearch(""); }}
                                  className="w-full justify-start rounded-none border-b h-9 text-xs"
                                >
                                  -- ไม่ระบุ --
                                </Button>
                                {filteredLocationOptions.length > 0 ? (
                                  <div className="flex flex-col">
                                    {filteredLocationOptions.map((loc) => (
                                      <Button
                                        key={loc.id}
                                        variant="ghost"
                                        type="button"
                                        onClick={() => {
                                          field.onChange(loc.name);
                                          setIsLocationPopoverOpen(false);
                                          setLocationSearch("");
                                        }}
                                        className="justify-start font-normal h-9 rounded-none border-b last:border-0 text-xs text-left"
                                      >
                                        <MapPin className="mr-2 h-3 w-3 text-muted-foreground shrink-0" />
                                        <span className="truncate">{loc.name}</span>
                                      </Button>
                                    ))}
                                  </div>
                                ) : (
                                  <div className="p-4 text-center text-xs text-muted-foreground italic">
                                    {locationSearch ? "ไม่พบพิกัดเดิม" : "พิมพ์เพื่อค้นหา..."}
                                  </div>
                                )}
                              </ScrollArea>
                            </PopoverContent>
                          </Popover>
                          <FormMessage />
                        </FormItem>
                      )} />
                    </div>

                    <div className="col-span-7">
                      <Label className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-2 block">พิกัดตำแหน่ง</Label>
                      <div className="h-9 px-3 py-2 rounded-md border-2 border-dashed border-blue-200 bg-blue-50/30 text-[10px] flex items-center italic text-blue-700">
                        {selectedLocationZone ? (
                          <div className="flex items-center gap-1.5 truncate">
                            <Info className="h-3 w-3 shrink-0" />
                            <span className="truncate">{selectedLocationZone}</span>
                          </div>
                        ) : (
                          <span className="text-muted-foreground/50">ระบุชั้นจัดเก็บเพื่อดูพิกัด...</span>
                        )}
                      </div>
                    </div>
                  </div>

                  <FormField name="details" control={form.control} render={({ field }) => (
                    <FormItem>
                      <FormLabel>รายละเอียดเพิ่มเติม</FormLabel>
                      <FormControl>
                        <Textarea placeholder="ระบุข้อมูลแจ้งไว้..." {...field} disabled={isSubmitting} className="h-20 text-sm" />
                      </FormControl>
                    </FormItem>
                  )} />
                </div>
              </div>
              <DialogFooter className="pt-4 border-t mt-4">
                <Button variant="outline" type="button" onClick={() => setIsDialogOpen(false)} disabled={isSubmitting}>ยกเลิก</Button>
                <Button type="submit" disabled={isSubmitting}>
                  {isSubmitting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />} 
                  {isEditingMode ? "บันทึกการแก้ไข" : "เพิ่มสินค้า"}
                </Button>
              </DialogFooter>
            </form>
          </Form>
        </DialogContent>
      </Dialog>

      {zoomedImageUrl && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/80 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="ดูรูปภาพขยาย"
          onClick={() => setZoomedImageUrl(null)}
          onKeyDown={(e) => {
            if (e.key === "Escape") setZoomedImageUrl(null);
          }}
        >
          <button
            type="button"
            className="absolute top-4 right-4 rounded-full bg-white/10 p-2 text-white hover:bg-white/20"
            onClick={() => setZoomedImageUrl(null)}
            aria-label="ปิด"
          >
            <X className="h-5 w-5" />
          </button>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={zoomedImageUrl}
            alt="รูปขยาย"
            className="max-w-[95vw] max-h-[90vh] w-auto h-auto object-contain rounded-md shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}

      <Dialog open={isAdjustingStock} onOpenChange={setIsAdjustingStock}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader><DialogTitle>ปรับปรุงสต็อก: {editingPart?.name}</DialogTitle></DialogHeader>
          <Form {...adjustForm}>
            <form onSubmit={adjustForm.handleSubmit(onAdjustStock)} className="space-y-6">
              <FormField name="type" render={({ field }) => (
                <FormItem>
                  <FormControl>
                    <RadioGroup onValueChange={field.onChange} defaultValue={field.value} className="flex flex-col gap-2">
                      <FormItem className="flex items-center space-x-3 space-y-0 p-3 border rounded-lg">
                        <FormControl><RadioGroupItem value="ADJUST_ADD" /></FormControl>
                        <Label className="font-normal text-green-600 flex items-center gap-2 cursor-pointer"><TrendingUp className="h-4 w-4"/> ปรับเพิ่ม</Label>
                      </FormItem>
                      <FormItem className="flex items-center space-x-3 space-y-0 p-3 border rounded-lg">
                        <FormControl><RadioGroupItem value="ADJUST_REMOVE" /></FormControl>
                        <Label className="font-normal text-destructive flex items-center gap-2 cursor-pointer"><TrendingDown className="h-4 w-4"/> ปรับลด</Label>
                      </FormItem>
                    </RadioGroup>
                  </FormControl>
                </FormItem>
              )} />
              <FormField name="diffQty" render={({ field }) => (<FormItem><FormLabel>จำนวนที่ปรับปรุง</FormLabel><FormControl><Input type="number" step="any" {...field} /></FormControl></FormItem>)} />
              <FormField name="notes" render={({ field }) => (<FormItem><FormLabel>เหตุผล <span className="text-destructive">*</span></FormLabel><FormControl><Textarea placeholder="เช่น ปรับปรุงตามยอดนับจริง..." {...field} /></FormControl><FormMessage /></FormItem>)} />
              <DialogFooter>
                <Button variant="outline" type="button" onClick={() => setIsAdjustingStock(false)}>ยกเลิก</Button>
                <Button type="submit" disabled={isAdjustmentSubmitting}>
                  {isAdjustmentSubmitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}ยืนยัน
                </Button>
              </DialogFooter>
            </form>
          </Form>
        </DialogContent>
      </Dialog>

      <Dialog open={isScannerOpen} onOpenChange={(o) => !o && stopScanner()}>
        <DialogContent className="sm:max-w-md p-0 overflow-hidden bg-black">
          <div className="relative aspect-square">
            <video ref={videoRef} className="w-full h-full object-cover" autoPlay muted playsInline />
            <div className="absolute inset-0 border-2 border-primary/50 m-12 rounded-lg pointer-events-none">
              <div className="absolute top-1/2 left-0 right-0 h-0.5 bg-red-500 animate-pulse" />
            </div>
          </div>
          <DialogFooter className="p-4 bg-background"><Button variant="outline" className="w-full" onClick={stopScanner}>ยกเลิก</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={isSearchScannerOpen} onOpenChange={(open) => !open && stopSearchScanner()}>
        <DialogContent className="sm:max-w-md p-0 overflow-hidden bg-black">
          <div className="relative aspect-square">
            <video ref={searchVideoRef} className="w-full h-full object-cover" autoPlay muted playsInline />
            <div className="absolute inset-0 border-2 border-primary/50 m-12 rounded-lg pointer-events-none">
              <div className="absolute top-1/2 left-0 right-0 h-0.5 bg-red-500 animate-pulse" />
            </div>
          </div>
          <DialogFooter className="p-4 bg-background"><Button variant="outline" className="w-full" onClick={stopSearchScanner}>ยกเลิก</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!partToDelete} onOpenChange={(o) => !o && setPartToDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>ลบสินค้า?</AlertDialogTitle><AlertDialogDescription>คุณต้องการลบอะไหล่ "{partToDelete?.name}" ออกจากระบบใช่หรือไม่?</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>ยกเลิก</AlertDialogCancel><AlertDialogAction onClick={confirmDelete} className="bg-destructive">ลบ</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
