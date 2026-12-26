package com.rokosolutions.signage

import android.content.Context
import android.os.Handler
import androidx.annotation.OptIn
import androidx.media3.common.Format
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.Renderer
import androidx.media3.exoplayer.mediacodec.MediaCodecInfo
import androidx.media3.exoplayer.mediacodec.MediaCodecSelector
import androidx.media3.exoplayer.video.MediaCodecVideoRenderer
import androidx.media3.exoplayer.video.VideoRendererEventListener

/**
 * Opens the video decoder with room for every size the panel accepts. Normally it only has room for the first
 * video, and a larger one after it needs a new decoder, which shows as a short black picture.
 */
@OptIn(UnstableApi::class)
class RoomyRenderers(context: Context) : DefaultRenderersFactory(context) {
    override fun buildVideoRenderers(
        context: Context, extensionRendererMode: Int, mediaCodecSelector: MediaCodecSelector, enableDecoderFallback: Boolean,
        eventHandler: Handler, eventListener: VideoRendererEventListener, allowedVideoJoiningTimeMs: Long, out: ArrayList<Renderer>,
    ) {
        out.add(RoomyVideo(MediaCodecVideoRenderer.Builder(context)
            .setCodecAdapterFactory(codecAdapterFactory).setMediaCodecSelector(mediaCodecSelector).setEnableDecoderFallback(enableDecoderFallback)
            .setAllowedJoiningTimeMs(allowedVideoJoiningTimeMs).setEventHandler(eventHandler).setEventListener(eventListener)))
    }

    private class RoomyVideo(builder: Builder) : MediaCodecVideoRenderer(builder) {
        override fun getCodecMaxValues(codecInfo: MediaCodecInfo, format: Format, streamFormats: Array<out Format>): CodecMaxValues {
            val usual = super.getCodecMaxValues(codecInfo, format, streamFormats)
            val (width, height) = when {
                codecInfo.isVideoSizeAndRateSupportedV21(LONG, LONG, 30.0) -> LONG to LONG // wide and tall videos
                codecInfo.isVideoSizeAndRateSupportedV21(LONG, SHORT, 30.0) -> LONG to SHORT
                else -> return usual
            }
            return CodecMaxValues(maxOf(usual.width, width), maxOf(usual.height, height), maxOf(usual.inputSize, LONG * SHORT * 3 / 4))
        }
    }

    private companion object {
        const val LONG = 1920
        const val SHORT = 1080
    }
}
