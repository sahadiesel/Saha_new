import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:image/image.dart' as img;
import 'package:intake/data_location.dart';
import 'package:intake/photo_bytes.dart';

void main() {
  test('photo urls try the Singapore bucket before the stored link', () {
    const stored =
        'https://firebasestorage.googleapis.com/v0/b/studio-5187516946-67996.firebasestorage.app/o/jobs%2Ftemp%2Fa.jpg?alt=media&token=abc';
    final urls = storagePhotoUrls(stored);
    expect(urls.first, contains('/b/shd-bucket-sg/'));
    expect(urls.last, stored);
    expect(storageObjectPath(stored), 'jobs/temp/a.jpg');
  });

  test('a small jpeg is stored unchanged and a large photo stays under 500KB', () {
    final tiny = Uint8List.fromList([0xFF, 0xD8, 0xFF, 0xD9]);
    final kept = prepareStoredPhoto(tiny);
    expect(kept.contentType, 'image/jpeg');
    expect(kept.bytes, tiny);

    final picture = img.Image(width: 900, height: 700);
    for (var y = 0; y < picture.height; y += 3) {
      for (var x = 0; x < picture.width; x += 3) {
        picture.setPixelRgb(x, y, (x * 17 + y) % 256, (x * 3) % 256, (y * 11) % 256);
      }
    }
    final noisy = Uint8List.fromList(img.encodeJpg(picture, quality: 100));
    final stored = prepareStoredPhoto(noisy);
    expect(stored.bytes.length, lessThanOrEqualTo(maxStoredPhotoBytes));
    expect(stored.contentType, 'image/jpeg');
  });
}
