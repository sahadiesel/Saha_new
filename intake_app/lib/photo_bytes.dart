import 'dart:math' as math;
import 'dart:typed_data';

import 'package:image/image.dart' as img;

const maxStoredPhotoBytes = 500 * 1024;

class StoredPhoto {
  const StoredPhoto(this.bytes, this.contentType);

  final Uint8List bytes;
  final String contentType;
}

bool _isJpeg(Uint8List bytes) => bytes.length >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF;

bool _isPng(Uint8List bytes) =>
    bytes.length >= 8 && bytes[0] == 0x89 && bytes[1] == 0x50 && bytes[2] == 0x4E && bytes[3] == 0x47;

/// Keep a photo that is already small. Larger photos become a JPEG of at most 500KB.
StoredPhoto prepareStoredPhoto(Uint8List bytes) {
  if (bytes.length <= maxStoredPhotoBytes && _isJpeg(bytes)) {
    return StoredPhoto(bytes, 'image/jpeg');
  }
  if (bytes.length <= maxStoredPhotoBytes && _isPng(bytes)) {
    return StoredPhoto(bytes, 'image/png');
  }

  final decoded = img.decodeImage(bytes);
  if (decoded == null) {
    throw StateError('เปิดไฟล์รูปไม่สำเร็จ กรุณาใช้ไฟล์ JPG หรือ PNG');
  }

  var quality = 82;
  var longEdge = math.min(1920, math.max(decoded.width, decoded.height));
  for (var attempt = 0; attempt < 24; attempt++) {
    var working = decoded;
    final maxDim = math.max(working.width, working.height);
    if (maxDim > longEdge) {
      final scale = longEdge / maxDim;
      working = img.copyResize(
        working,
        width: math.max(1, (working.width * scale).round()),
        height: math.max(1, (working.height * scale).round()),
        interpolation: img.Interpolation.linear,
      );
    }
    final jpg = img.encodeJpg(working, quality: quality);
    if (jpg.length <= maxStoredPhotoBytes) {
      return StoredPhoto(Uint8List.fromList(jpg), 'image/jpeg');
    }
    if (quality > 45) {
      quality -= 8;
    } else {
      longEdge = math.max(320, (longEdge * 0.82).round());
    }
  }
  throw StateError('ไม่สามารถบีบอัดรูปให้ไม่เกิน 500KB ได้');
}
