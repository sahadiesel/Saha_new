import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_storage/firebase_storage.dart';

const firestoreDatabaseId = 'shddatasg';
const storageBucketName = 'shd-bucket-sg';

FirebaseFirestore get appFirestore => FirebaseFirestore.instanceFor(
      app: Firebase.app(),
      databaseId: firestoreDatabaseId,
    );

FirebaseStorage get appStorage => FirebaseStorage.instanceFor(
      app: Firebase.app(),
      bucket: storageBucketName,
    );

String storageFileUrl(String url) {
  const legacy = [
    'studio-5187516946-67996.firebasestorage.app',
    'studio-5187516946-67996.appspot.com',
  ];
  var out = url;
  for (final bucket in legacy) {
    out = out.replaceAll('/b/$bucket/', '/b/$storageBucketName/');
  }
  return out;
}

/// Singapore copy first, then the URL stored on the job if it still points at the old bucket.
List<String> storagePhotoUrls(String url) {
  final trimmed = url.trim();
  final rewritten = storageFileUrl(trimmed);
  if (rewritten == trimmed) return [trimmed];
  return [rewritten, trimmed];
}

/// Object path inside a Firebase download URL, such as `jobs/temp/photo.jpg`.
String? storageObjectPath(String url) {
  final uri = Uri.tryParse(url);
  if (uri == null) return null;
  final segments = uri.pathSegments;
  final index = segments.indexOf('o');
  if (index < 0 || index + 1 >= segments.length) return null;
  final path = segments.sublist(index + 1).join('/');
  if (path.isEmpty) return null;
  return path;
}
