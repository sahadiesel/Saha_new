import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:flutter/material.dart';

import 'data_location.dart';
import 'intake_page.dart';
import 'new_customer.dart';

class NewCustomerPage extends StatefulWidget {
  const NewCustomerPage({super.key, required this.customers, this.initialPhone = ''});

  final List<IntakeCustomer> customers;
  final String initialPhone;

  @override
  State<NewCustomerPage> createState() => _NewCustomerPageState();
}

class _NewCustomerPageState extends State<NewCustomerPage> {
  late final TextEditingController _name;
  late final TextEditingController _phone;
  final _detail = TextEditingController();
  String? _source;
  bool _saving = false;

  @override
  void initState() {
    super.initState();
    _name = TextEditingController();
    _phone = TextEditingController(text: phoneDigits(widget.initialPhone).length >= 9 ? phoneDigits(widget.initialPhone) : '');
  }

  @override
  void dispose() {
    _name.dispose();
    _phone.dispose();
    _detail.dispose();
    super.dispose();
  }

  IntakeCustomer? _knownCustomer(String phone) {
    for (final customer in widget.customers) {
      final numbers = [customer.phone, ...customer.phones];
      if (numbers.any((number) => samePhone(number, phone))) return customer;
    }
    return null;
  }

  Future<IntakeCustomer?> _remoteCustomer(String phone) async {
    final stored = phoneDigits(phone);
    final byPhone = await appFirestore.collection('customers').where('phone', isEqualTo: stored).limit(1).get();
    if (byPhone.docs.isNotEmpty) return _fromDoc(byPhone.docs.first);
    final byList = await appFirestore.collection('customers').where('phones', arrayContains: stored).limit(1).get();
    if (byList.docs.isNotEmpty) return _fromDoc(byList.docs.first);
    return null;
  }

  IntakeCustomer _fromDoc(QueryDocumentSnapshot<Map<String, dynamic>> doc) {
    final data = doc.data();
    return IntakeCustomer(
      id: doc.id,
      name: (data['name'] as String?)?.trim().isNotEmpty == true ? (data['name'] as String).trim() : doc.id,
      phone: (data['phone'] as String?) ?? '',
      phones: [
        for (final number in data['phones'] as List<dynamic>? ?? const [])
          if (number is String && number.trim().isNotEmpty) number.trim(),
      ],
      taxName: (data['taxName'] as String?)?.trim(),
    );
  }

  Future<void> _useExisting(IntakeCustomer customer) async {
    final use = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('พบข้อมูลซ้ำในระบบ'),
        content: Text('เบอร์ ${customer.phone} มีอยู่แล้วในชื่อ ${customer.name}'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('ยกเลิก')),
          FilledButton(onPressed: () => Navigator.pop(context, true), child: const Text('ใช้ลูกค้านี้')),
        ],
      ),
    );
    if (use == true && mounted) Navigator.pop(context, customer);
  }

  Future<void> _save() async {
    final problem = validateNewCustomer(
      name: _name.text,
      phone: _phone.text,
      source: _source,
      detail: _detail.text,
    );
    if (problem != null) {
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(problem)));
      return;
    }
    final local = _knownCustomer(_phone.text);
    if (local != null) {
      await _useExisting(local);
      return;
    }

    setState(() => _saving = true);
    try {
      final remote = await _remoteCustomer(_phone.text);
      if (!mounted) return;
      if (remote != null) {
        setState(() => _saving = false);
        await _useExisting(remote);
        return;
      }
      final fields = newCustomerFields(
        name: _name.text,
        phone: _phone.text,
        source: _source!,
        detail: _detail.text,
      );
      final ref = await appFirestore.collection('customers').add({
        ...fields,
        'createdAt': FieldValue.serverTimestamp(),
        'updatedAt': FieldValue.serverTimestamp(),
      });
      if (!mounted) return;
      Navigator.pop(
        context,
        IntakeCustomer(id: ref.id, name: fields['name'] as String, phone: fields['phone'] as String, phones: [fields['phone'] as String]),
      );
    } catch (error) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('เพิ่มลูกค้าไม่สำเร็จ: $error')));
      setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('เพิ่มลูกค้าใหม่')),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 16, 16, 32),
        children: [
          TextField(
            controller: _name,
            enabled: !_saving,
            textInputAction: TextInputAction.next,
            maxLength: 199,
            decoration: const InputDecoration(labelText: 'ชื่อลูกค้า'),
          ),
          const SizedBox(height: 8),
          TextField(
            controller: _phone,
            enabled: !_saving,
            keyboardType: TextInputType.phone,
            maxLength: 20,
            decoration: const InputDecoration(labelText: 'เบอร์โทรศัพท์'),
          ),
          const SizedBox(height: 8),
          Text('ลูกค้ารู้จักร้านจากช่องทางไหน', style: Theme.of(context).textTheme.titleSmall),
          const SizedBox(height: 4),
          RadioGroup<String>(
            groupValue: _source,
            onChanged: (value) {
              if (!_saving) setState(() => _source = value);
            },
            child: Column(
              children: [
                for (final source in acquisitionSources)
                  RadioListTile<String>(
                    value: source.$1,
                    contentPadding: EdgeInsets.zero,
                    title: Text(source.$2),
                  ),
              ],
            ),
          ),
          const SizedBox(height: 8),
          TextField(
            controller: _detail,
            enabled: !_saving,
            minLines: 2,
            maxLines: 4,
            maxLength: 2000,
            decoration: const InputDecoration(
              labelText: 'รายละเอียดเพิ่มเติม (ถ้ามี)',
              alignLabelWithHint: true,
            ),
          ),
          const SizedBox(height: 16),
          FilledButton(
            onPressed: _saving ? null : _save,
            style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(52), backgroundColor: const Color(0xFF0D9488)),
            child: Text(_saving ? 'กำลังบันทึก' : 'บันทึกลูกค้า'),
          ),
        ],
      ),
    );
  }
}
