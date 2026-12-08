package expo.modules.t3nativecontrols

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorMatrix
import android.graphics.ColorMatrixColorFilter
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.RenderEffect
import android.graphics.RenderNode
import android.graphics.RuntimeShader
import android.graphics.Shader
import android.os.Build
import android.view.View
import android.view.ViewTreeObserver
import androidx.annotation.RequiresApi
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.views.ExpoView
import java.lang.ref.WeakReference
import java.util.Collections
import java.util.WeakHashMap
import kotlin.math.ceil

class T3GlassModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("T3Glass")

    View(T3GlassTargetView::class) {
      Name("T3GlassTarget")
      Prop("targetKey") { view: T3GlassTargetView, value: String? -> view.setTargetKey(value) }
    }

    View(T3GlassView::class) {
      Name("T3Glass")
      Prop("targetKey") { view: T3GlassView, value: String? -> view.setTargetKey(value) }
      Prop("cornerRadius") { view: T3GlassView, value: Float -> view.cornerRadiusDp = value }
      Prop("dark") { view: T3GlassView, value: Boolean -> view.dark = value }
      Prop("material") { view: T3GlassView, value: Map<String, Double> ->
        view.material = T3GlassMaterial.from(value)
      }
      Prop("tintColor") { view: T3GlassView, value: Int -> view.tintColor = value }
      Prop("backdropColor") { view: T3GlassView, value: Int -> view.backdropColor = value }
      Prop("fallbackColor") { view: T3GlassView, value: Int -> view.fallbackColor = value }
      OnViewDidUpdateProps { view: T3GlassView -> view.onPropsUpdated() }
    }
  }
}

internal data class T3GlassMaterial(
  val frost: Float,
  val depth: Float,
  val saturation: Float,
  val tintAlpha: Float,
  val gain: Float,
  val contrast: Float,
  val rim: Float,
  val rimFrost: Float
) {
  companion object {
    val DEFAULT = T3GlassMaterial(6f, 2f, 1.8f, 0.06f, 0.86f, 1f, 0.32f, 0.08f)

    fun from(map: Map<String, Double>) = T3GlassMaterial(
      frost = map["frost"]?.toFloat() ?: DEFAULT.frost,
      depth = map["depth"]?.toFloat() ?: DEFAULT.depth,
      saturation = map["saturation"]?.toFloat() ?: DEFAULT.saturation,
      tintAlpha = map["tintAlpha"]?.toFloat() ?: DEFAULT.tintAlpha,
      gain = map["gain"]?.toFloat() ?: DEFAULT.gain,
      contrast = map["contrast"]?.toFloat() ?: DEFAULT.contrast,
      rim = map["rim"]?.toFloat() ?: DEFAULT.rim,
      rimFrost = map["rimFrost"]?.toFloat() ?: DEFAULT.rimFrost,
    )
  }
}

// JS names each target, so glass finds its backdrop without resolving a view tag in an effect.
internal object T3GlassTargets {
  private val targets = HashMap<String, WeakReference<T3GlassTargetView>>()

  fun register(key: String, view: T3GlassTargetView) {
    targets[key] = WeakReference(view)
  }

  fun unregister(key: String, view: T3GlassTargetView) {
    if (targets[key]?.get() === view) targets.remove(key)
  }

  fun find(key: String): T3GlassTargetView? = targets[key]?.get()
}

class T3GlassTargetView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  internal val recorder: T3GlassRecorder? =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) T3GlassRecorder() else null
  private val dependents: MutableSet<T3GlassView> = Collections.newSetFromMap(WeakHashMap())
  private var targetKey: String? = null

  fun setTargetKey(value: String?) {
    if (value == targetKey) return
    targetKey?.let { T3GlassTargets.unregister(it, this) }
    targetKey = value
    if (value != null && isAttachedToWindow) T3GlassTargets.register(value, this)
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    targetKey?.let { T3GlassTargets.register(it, this) }
  }

  override fun onDetachedFromWindow() {
    targetKey?.let { T3GlassTargets.unregister(it, this) }
    super.onDetachedFromWindow()
  }

  internal fun addDependent(glass: T3GlassView) {
    if (dependents.add(glass)) recorder?.setTextureBacked(true)
  }

  internal fun removeDependent(glass: T3GlassView) {
    if (dependents.remove(glass)) recorder?.setTextureBacked(dependents.isNotEmpty())
  }

  internal fun drawChildren(canvas: Canvas) {
    super.dispatchDraw(canvas)
  }

  override fun dispatchDraw(canvas: Canvas) {
    val recorder = recorder?.takeIf { canvas.isHardwareAccelerated && width > 0 && height > 0 }
    if (recorder == null) {
      super.dispatchDraw(canvas)
      return
    }
    recorder.record(this, canvas)
    for (glass in dependents.toList()) glass.postInvalidateOnAnimation()
  }

  // A scrolling or animating descendant redraws its own display list without re-running
  // dispatchDraw here, and a node drawn under a second parent does not damage that parent.
  override fun onDescendantInvalidated(child: View, target: View) {
    super.onDescendantInvalidated(child, target)
    for (glass in dependents) glass.invalidate()
  }
}

@RequiresApi(Build.VERSION_CODES.S)
internal class T3GlassRecorder {
  val node = RenderNode("T3GlassTarget")

  // Each glass pass draws this node again. Without a layer that replays the whole subtree on the
  // render thread once per pass; with one, glass samples a texture rasterized once per frame.
  fun setTextureBacked(enabled: Boolean) {
    node.setUseCompositingLayer(enabled, null)
  }

  fun record(target: T3GlassTargetView, canvas: Canvas) {
    node.setPosition(0, 0, target.width, target.height)
    val recording = node.beginRecording()
    try {
      target.drawChildren(recording)
    } finally {
      node.endRecording()
    }
    canvas.drawRenderNode(node)
  }

  fun drawInto(node: RenderNode, glass: T3GlassView, margin: Int, dx: Float, dy: Float) {
    node.setPosition(-margin, -margin, glass.width + margin, glass.height + margin)
    val canvas = node.beginRecording()
    try {
      canvas.drawColor(glass.backdropColor)
      canvas.translate(margin - dx, margin - dy)
      canvas.drawRenderNode(this.node)
    } finally {
      node.endRecording()
    }
  }
}

class T3GlassView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  internal var cornerRadiusDp = 0f
  internal var dark = true
  internal var material = T3GlassMaterial.DEFAULT
  internal var tintColor = Color.rgb(20, 20, 24)
  internal var backdropColor = Color.BLACK
  internal var fallbackColor = Color.argb(230, 32, 32, 36)

  private var targetKey: String? = null
  private var target: T3GlassTargetView? = null
  private val renderer: T3GlassRenderer? = when {
    Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU -> T3GlassRefractionRenderer()
    Build.VERSION.SDK_INT >= Build.VERSION_CODES.S -> T3GlassBlurRenderer()
    else -> null
  }
  private val solidPaint = Paint(Paint.ANTI_ALIAS_FLAG)
  private val bounds = RectF()
  private val glassLocation = IntArray(2)
  private val targetLocation = IntArray(2)
  private var drawnDx = Int.MIN_VALUE
  private var drawnDy = Int.MIN_VALUE

  private val preDrawListener = ViewTreeObserver.OnPreDrawListener {
    val current = resolveTarget()
    if (current != null && renderer != null) {
      getLocationInWindow(glassLocation)
      current.getLocationInWindow(targetLocation)
      if (glassLocation[0] - targetLocation[0] != drawnDx ||
        glassLocation[1] - targetLocation[1] != drawnDy
      ) {
        invalidate()
      }
    }
    true
  }

  init {
    setWillNotDraw(false)
  }

  internal val density get() = resources.displayMetrics.density
  internal val cornerRadiusPx get() = cornerRadiusDp * density

  fun setTargetKey(value: String?) {
    if (value == targetKey) return
    target?.removeDependent(this)
    target = null
    targetKey = value
    resolveTarget()
    invalidate()
  }

  fun onPropsUpdated() {
    renderer?.invalidateConfig()
    invalidate()
  }

  private fun resolveTarget(): T3GlassTargetView? {
    val cached = target
    if (cached != null && !cached.isAttachedToWindow) {
      cached.removeDependent(this)
      target = null
    }
    return target ?: findTarget()?.also {
      it.addDependent(this)
      target = it
    }
  }

  private fun findTarget(): T3GlassTargetView? {
    val key = targetKey
    val found = if (key != null && isAttachedToWindow) T3GlassTargets.find(key) else null
    return found?.takeUnless { isDescendantOf(it) }
  }

  private fun isDescendantOf(view: View): Boolean {
    var parent = parent
    while (parent != null) {
      if (parent === view) return true
      parent = parent.parent
    }
    return false
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    viewTreeObserver.addOnPreDrawListener(preDrawListener)
    resolveTarget()
  }

  override fun onDetachedFromWindow() {
    viewTreeObserver.removeOnPreDrawListener(preDrawListener)
    target?.removeDependent(this)
    target = null
    drawnDx = Int.MIN_VALUE
    drawnDy = Int.MIN_VALUE
    super.onDetachedFromWindow()
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    renderer?.invalidateConfig()
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    if (width <= 0 || height <= 0) return
    val current = resolveTarget()
    val recorder = current?.recorder?.takeIf { canvas.isHardwareAccelerated }
    val renderer = renderer?.takeIf { recorder != null && it.canDraw(recorder) }
    if (current == null || recorder == null || renderer == null) {
      drawSolid(canvas)
      return
    }
    getLocationInWindow(glassLocation)
    current.getLocationInWindow(targetLocation)
    drawnDx = glassLocation[0] - targetLocation[0]
    drawnDy = glassLocation[1] - targetLocation[1]
    renderer.draw(canvas, this, recorder, drawnDx.toFloat(), drawnDy.toFloat())
  }

  private fun drawSolid(canvas: Canvas) {
    solidPaint.color = fallbackColor
    bounds.set(0f, 0f, width.toFloat(), height.toFloat())
    val radius = minOf(cornerRadiusPx, width / 2f, height / 2f)
    canvas.drawRoundRect(bounds, radius, radius, solidPaint)
  }
}

internal interface T3GlassRenderer {
  fun invalidateConfig()
  fun canDraw(recorder: T3GlassRecorder): Boolean
  fun draw(canvas: Canvas, glass: T3GlassView, recorder: T3GlassRecorder, dx: Float, dy: Float)
}

private fun blurMargin(sigmaPx: Float) = ceil(3f * sigmaPx).toInt() + 1

@RequiresApi(Build.VERSION_CODES.S)
internal class T3GlassBlurRenderer : T3GlassRenderer {
  private val node = RenderNode("T3GlassBlur")
  private val clip = Path()
  private val bounds = RectF()
  private val tintPaint = Paint(Paint.ANTI_ALIAS_FLAG)
  private val rimPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
  private var configured = false
  private var margin = 0

  override fun invalidateConfig() {
    configured = false
  }

  override fun canDraw(recorder: T3GlassRecorder) = recorder.node.hasDisplayList()

  private fun configure(glass: T3GlassView) {
    val material = glass.material
    val sigma = material.frost * glass.density
    margin = blurMargin(sigma)
    val colorFilter = RenderEffect.createColorFilterEffect(
      ColorMatrixColorFilter(T3GlassColor.matrix(material)),
    )
    node.setRenderEffect(
      if (sigma >= 0.5f) {
        RenderEffect.createChainEffect(
          colorFilter,
          RenderEffect.createBlurEffect(sigma, sigma, Shader.TileMode.CLAMP),
        )
      } else {
        colorFilter
      },
    )
    val w = glass.width.toFloat()
    val h = glass.height.toFloat()
    val radius = minOf(glass.cornerRadiusPx, w / 2f, h / 2f)
    bounds.set(0f, 0f, w, h)
    clip.reset()
    clip.addRoundRect(bounds, radius, radius, Path.Direction.CW)
    tintPaint.color = T3GlassColor.withAlpha(glass.tintColor, material.tintAlpha)
    val stroke = maxOf(1f, 0.3f * glass.density)
    rimPaint.strokeWidth = stroke
    rimPaint.shader = LinearGradient(
      0f,
      0f,
      w,
      h,
      intArrayOf(
        T3GlassColor.withAlpha(Color.WHITE, material.rim),
        T3GlassColor.withAlpha(Color.WHITE, material.rim * 0.25f),
        T3GlassColor.withAlpha(Color.WHITE, material.rim * 0.55f),
      ),
      floatArrayOf(0f, 0.5f, 1f),
      Shader.TileMode.CLAMP,
    )
    configured = true
  }

  override fun draw(
    canvas: Canvas,
    glass: T3GlassView,
    recorder: T3GlassRecorder,
    dx: Float,
    dy: Float
  ) {
    if (!configured) configure(glass)
    recorder.drawInto(node, glass, margin, dx, dy)
    val save = canvas.save()
    canvas.clipPath(clip)
    canvas.drawRenderNode(node)
    canvas.drawPath(clip, tintPaint)
    canvas.restoreToCount(save)
    val inset = rimPaint.strokeWidth / 2f
    val fit = minOf(glass.cornerRadiusPx, bounds.width() / 2f, bounds.height() / 2f)
    val radius = maxOf(0f, fit - inset)
    canvas.drawRoundRect(
      bounds.left + inset,
      bounds.top + inset,
      bounds.right - inset,
      bounds.bottom - inset,
      radius,
      radius,
      rimPaint,
    )
  }
}

@RequiresApi(Build.VERSION_CODES.TIRAMISU)
internal class T3GlassRefractionRenderer : T3GlassRenderer {
  private val frostedNode = RenderNode("T3GlassFrosted")
  private val sharpNode = RenderNode("T3GlassSharp")
  private var configured = false
  private var sharpRim = false
  private var margin = 0

  override fun invalidateConfig() {
    configured = false
  }

  override fun canDraw(recorder: T3GlassRecorder) = recorder.node.hasDisplayList()

  private fun shader(glass: T3GlassView, sharp: Boolean): RuntimeShader {
    val material = glass.material
    return RuntimeShader(T3_GLASS_AGSL).apply {
      setFloatUniform("size", glass.width.toFloat(), glass.height.toFloat())
      setFloatUniform("origin", margin.toFloat(), margin.toFloat())
      setFloatUniform("density", glass.density)
      setFloatUniform("radius", glass.cornerRadiusDp)
      setFloatUniform("depth", material.depth)
      setFloatUniform("saturation", material.saturation)
      setFloatUniform(
        "tint",
        Color.red(glass.tintColor) / 255f,
        Color.green(glass.tintColor) / 255f,
        Color.blue(glass.tintColor) / 255f,
        material.tintAlpha,
      )
      setFloatUniform("gain", material.gain)
      setFloatUniform("contrast", material.contrast)
      setFloatUniform("rim", material.rim)
      setFloatUniform("rimFrost", material.rimFrost)
      setFloatUniform("sharp", if (sharp) 1f else 0f)
    }
  }

  private fun configure(glass: T3GlassView) {
    val sigma = glass.material.frost * glass.density
    margin = blurMargin(sigma)
    val frosted = RenderEffect.createRuntimeShaderEffect(shader(glass, false), "content")
    frostedNode.setRenderEffect(
      if (sigma >= 0.5f) {
        RenderEffect.createChainEffect(
          frosted,
          RenderEffect.createBlurEffect(sigma, sigma, Shader.TileMode.CLAMP),
        )
      } else {
        frosted
      },
    )
    sharpRim = glass.material.rimFrost < 1f
    sharpNode.setRenderEffect(
      if (sharpRim) {
        RenderEffect.createRuntimeShaderEffect(shader(glass, true), "content")
      } else {
        null
      },
    )
    configured = true
  }

  override fun draw(
    canvas: Canvas,
    glass: T3GlassView,
    recorder: T3GlassRecorder,
    dx: Float,
    dy: Float
  ) {
    if (!configured) configure(glass)
    recorder.drawInto(frostedNode, glass, margin, dx, dy)
    canvas.drawRenderNode(frostedNode)
    if (!sharpRim) return
    recorder.drawInto(sharpNode, glass, margin, dx, dy)
    canvas.drawRenderNode(sharpNode)
  }
}

internal object T3GlassColor {
  fun withAlpha(color: Int, alpha: Float) = Color.argb(
    (alpha.coerceIn(0f, 1f) * 255f).toInt(),
    Color.red(color),
    Color.green(color),
    Color.blue(color)
  )

  fun matrix(material: T3GlassMaterial): ColorMatrix {
    val scale = material.gain * material.contrast
    val offset = 0.5f * (1f - material.contrast) * 255f
    return ColorMatrix().apply {
      setSaturation(material.saturation)
      postConcat(
        ColorMatrix(
          floatArrayOf(
            scale, 0f, 0f, 0f, offset,
            0f, scale, 0f, 0f, offset,
            0f, 0f, scale, 0f, offset,
            0f, 0f, 0f, 1f, 0f,
          ),
        ),
      )
    }
  }
}

// Port of the approved WebGL prototype's fragment shader: one shape per view, frost comes from the
// RenderEffect blur, and the sharp pass keeps only the rim band so the edge refracts unblurred.
// A material with rimFrost 1 skips the sharp pass.
private const val T3_GLASS_AGSL = """
uniform shader content;
uniform float2 size;
uniform float2 origin;
uniform float density;
uniform float radius;
uniform float depth;
uniform float saturation;
uniform float4 tint;
uniform float gain;
uniform float contrast;
uniform float rim;
uniform float rimFrost;
uniform float sharp;

float3 sd(float2 p, float2 h, float r) {
  float2 q = abs(p) - (h - r);
  float2 g = float2(p.x >= 0.0 ? 1.0 : -1.0, p.y >= 0.0 ? 1.0 : -1.0);
  if (q.x > 0.0 && q.y > 0.0) {
    float l = length(q);
    float2 n = q / l * g;
    return float3(l - r, n.x, n.y);
  }
  float2 n = q.x > q.y ? float2(g.x, 0.0) : float2(0.0, g.y);
  return float3(max(q.x, q.y) - r, n.x, n.y);
}

float hp(float t) {
  float q = t * (4.0 - t * (6.0 - t * (4.0 - t)));
  return pow(max(q, 0.0), 0.25);
}

float rs(float t, float B, float T) {
  if (t >= 1.0) return 0.0;
  float a = max(t, 0.001);
  float b = min(a + 0.001, 1.0);
  float i = atan((hp(b) - hp(a)) / 0.001 * T / B);
  return T * tan(i - asin(sin(i) / 1.5));
}

half4 main(float2 coord) {
  float2 h = size * 0.5 / density;
  float m = min(h.x, h.y);
  float r = min(radius, m);
  float2 p = (coord - origin) / density - h;
  float B = max(4.0, min(44.0, 2.0 * m * (m < 80.0 ? 1.0 / 3.0 : 0.421)));
  float rO = min(max(r, B), m);
  float2 n = sd(p, h, rO).yz;
  float D = -sd(p, h, r).x;
  float cov = clamp(D * density + 0.5, 0.0, 1.0);
  if (cov <= 0.0) return half4(0.0);
  float t = clamp(D / B, 0.0, 1.0);
  float2 v = -n * rs(t, B, B * depth);
  float3 c = float3(content.eval(coord + v * density).rgb);
  float l = dot(c, float3(0.2126, 0.7152, 0.0722));
  c = clamp(mix(float3(l), c, saturation), 0.0, 1.0);
  c = clamp(c * (gain * contrast) + 0.5 * (1.0 - contrast), 0.0, 1.0);
  c = mix(c, tint.rgb, tint.a);
  float f = dot(n, float2(-0.7071));
  float lit = pow(max(0.0, f), 1.6);
  float bk = pow(max(0.0, -f), 2.2) * 0.55;
  float Dd = D * density;
  float rw = max(0.3 * density, 1.0);
  float aa = clamp(Dd + 1.0, 0.0, 1.0);
  float ln = exp(-(Dd / rw) * (Dd / rw)) * (0.22 + 0.78 * (lit + bk));
  float so = exp(-Dd / (0.55 * B * density)) * 0.22 * (lit + 0.6 * bk);
  c = mix(c, float3(1.0), min(1.0, (ln + so) * aa * rim));
  float dz = (Dd - 1.6 * rw) / (0.9 * rw);
  c = mix(c, float3(0.0), exp(-dz * dz) * 0.03 * aa * (1.0 - lit));
  float a = cov * mix(1.0, (1.0 - smoothstep(0.0, 1.0, t)) * (1.0 - rimFrost), sharp);
  return half4(half3(c * a), half(a));
}
"""
