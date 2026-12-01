import 'dart:js_interop';

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:web/web.dart' as web;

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
    final objectFit = fit == BoxFit.contain ? 'contain' : 'cover';
    final tap = onTap;
    final view = HtmlElementView.fromTagName(
      tagName: 'div',
      hitTestBehavior: tap == null ? PlatformViewHitTestBehavior.transparent : PlatformViewHitTestBehavior.opaque,
      onElementCreated: (element) {
        final host = element as web.HTMLElement;
        host.style
          ..position = 'relative'
          ..width = '100%'
          ..height = '100%'
          ..overflow = 'hidden'
          ..backgroundColor = '#111111'
          ..pointerEvents = tap == null ? 'none' : 'auto';
        final image = web.HTMLImageElement()..src = urls.first;
        image.style
          ..position = 'absolute'
          ..inset = '0'
          ..width = '100%'
          ..height = '100%'
          ..objectFit = objectFit
          ..display = 'block'
          ..pointerEvents = tap == null ? 'none' : 'auto'
          ..cursor = tap == null ? 'default' : 'pointer';
        var attempt = 0;
        image.addEventListener(
          'error',
          (web.Event event) {
            attempt += 1;
            if (attempt < urls.length) image.src = urls[attempt];
          }.toJS,
        );
        if (tap != null) {
          image.addEventListener('click', (web.Event event) { tap(); }.toJS);
        }
        host.append(image);
      },
    );
    if (width == null && height == null) return SizedBox.expand(child: view);
    return SizedBox(width: width, height: height, child: view);
  }
}

