import 'package:flutter/material.dart';

import 'data_location.dart';

class StoragePhoto extends StatelessWidget {
  const StoragePhoto({super.key, required this.url, this.width, this.height, this.fit = BoxFit.cover, this.onTap});

  final String url;
  final double? width;
  final double? height;
  final BoxFit fit;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final urls = storagePhotoUrls(url);
    final image = _NetworkAttempt(urls: urls, index: 0, width: width, height: height, fit: fit);
    final tap = onTap;
    if (tap == null) return image;
    return GestureDetector(behavior: HitTestBehavior.opaque, onTap: tap, child: image);
  }
}

class _NetworkAttempt extends StatelessWidget {
  const _NetworkAttempt({
    required this.urls,
    required this.index,
    required this.width,
    required this.height,
    required this.fit,
  });

  final List<String> urls;
  final int index;
  final double? width;
  final double? height;
  final BoxFit fit;

  @override
  Widget build(BuildContext context) {
    return Image.network(
      urls[index],
      width: width,
      height: height,
      fit: fit,
      gaplessPlayback: true,
      loadingBuilder: (context, child, progress) {
        if (progress == null) return child;
        return _PhotoFrame(
          width: width,
          height: height,
          child: const SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2)),
        );
      },
      errorBuilder: (context, error, stackTrace) {
        if (index + 1 < urls.length) {
          return _NetworkAttempt(urls: urls, index: index + 1, width: width, height: height, fit: fit);
        }
        return _PhotoFrame(
          width: width,
          height: height,
          child: Icon(Icons.broken_image_outlined, color: Colors.blueGrey.shade400),
        );
      },
    );
  }
}

class _PhotoFrame extends StatelessWidget {
  const _PhotoFrame({required this.width, required this.height, required this.child});

  final double? width;
  final double? height;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      width: width,
      height: height,
      child: ColoredBox(color: Colors.blueGrey.shade100, child: Center(child: child)),
    );
  }
}
