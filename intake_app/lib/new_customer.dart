const acquisitionSources = <(String, String)>[
  ('REFERRAL', 'ลูกค้าแนะนำ'),
  ('GOOGLE', 'Google'),
  ('FACEBOOK', 'Facebook'),
  ('TIKTOK', 'Tiktok'),
  ('YOUTUBE', 'Youtube'),
  ('OTHER', 'อื่นๆ'),
];

String phoneDigits(String value) => value.replaceAll(RegExp(r'\D'), '');

String? validateNewCustomer({
  required String name,
  required String phone,
  required String? source,
  required String detail,
}) {
  final trimmedName = name.trim();
  if (trimmedName.isEmpty) return 'กรุณากรอกชื่อลูกค้า';
  if (trimmedName.length >= 200) return 'ชื่อลูกค้าต้องสั้นกว่า 200 ตัวอักษร';
  if (phoneDigits(phone).length < 9) return 'กรุณากรอกเบอร์โทรศัพท์ให้ถูกต้อง (อย่างน้อย 9 หลัก)';
  if (source == null || !acquisitionSources.any((item) => item.$1 == source)) {
    return 'กรุณาเลือกช่องทางที่ลูกค้ารู้จักร้าน';
  }
  if (detail.trim().length > 2000) return 'รายละเอียดต้องไม่เกิน 2000 ตัวอักษร';
  return null;
}

bool samePhone(String left, String right) {
  final digits = phoneDigits(left);
  return digits.length >= 9 && digits == phoneDigits(right);
}

/// Fields written the same way as the web customer form, without timestamps.
Map<String, dynamic> newCustomerFields({
  required String name,
  required String phone,
  required String source,
  required String detail,
}) {
  final storedPhone = phoneDigits(phone);
  return {
    'name': name.trim(),
    'phone': storedPhone,
    'phones': [storedPhone],
    'detail': detail.trim(),
    'useTax': false,
    'taxName': '',
    'taxAddress': '',
    'taxId': '',
    'taxPhone': '',
    'taxBranchType': null,
    'taxBranchNo': null,
    'acquisitionSource': source,
  };
}
