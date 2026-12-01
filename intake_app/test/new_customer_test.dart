import 'package:flutter_test/flutter_test.dart';
import 'package:intake/new_customer.dart';

void main() {
  test('a new customer needs a name, a 9-digit phone, and a source', () {
    expect(
      validateNewCustomer(name: '', phone: '0812345678', source: 'GOOGLE', detail: ''),
      'กรุณากรอกชื่อลูกค้า',
    );
    expect(
      validateNewCustomer(name: 'คุณใหม่', phone: '08123', source: 'GOOGLE', detail: ''),
      'กรุณากรอกเบอร์โทรศัพท์ให้ถูกต้อง (อย่างน้อย 9 หลัก)',
    );
    expect(
      validateNewCustomer(name: 'คุณใหม่', phone: '081-234-5678', source: null, detail: ''),
      'กรุณาเลือกช่องทางที่ลูกค้ารู้จักร้าน',
    );
    expect(validateNewCustomer(name: 'คุณใหม่', phone: '081-234-5678', source: 'REFERRAL', detail: ''), isNull);
  });

  test('the same digits count as a phone already in the system', () {
    expect(samePhone('081-234-5678', '0812345678'), isTrue);
    expect(samePhone('0899999999', '0812345678'), isFalse);
    expect(samePhone('123', '123'), isFalse);
  });

  test('saved customer keeps the phone digits and an empty tax profile', () {
    final fields = newCustomerFields(name: ' คุณใหม่ ', phone: '081-234-5678', source: 'FACEBOOK', detail: 'รถตู้');
    expect(fields['name'], 'คุณใหม่');
    expect(fields['phone'], '0812345678');
    expect(fields['phones'], ['0812345678']);
    expect(fields['acquisitionSource'], 'FACEBOOK');
    expect(fields['useTax'], isFalse);
    expect(fields['detail'], 'รถตู้');
  });
}
