export const heatmapVertexShader = /* glsl */ `
  varying vec2 vUv;

  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

export const heatmapFragmentShader = /* glsl */ `
  precision highp float;

  uniform sampler2D uField;
  uniform float uOpacity;
  uniform float uReveal;
  uniform float uTarget;
  uniform float uPulse;

  varying vec2 vUv;

  const float TEMP_MIN = -60.0;
  const float TEMP_MAX = 60.0;

  // Temperatures are packed into two 8-bit channels for 16-bit precision.
  float decodeTemp(vec2 uv) {
    vec4 texel = texture2D(uField, vec2(fract(uv.x), clamp(uv.y, 0.0, 1.0)));
    float q = texel.r * 255.0 * 256.0 + texel.g * 255.0;
    return mix(TEMP_MIN, TEMP_MAX, clamp(q / 65535.0, 0.0, 1.0));
  }

  // Thermal colour scale shared with the CSS legend.
  vec3 thermalRamp(float temperature) {
    float n = clamp((temperature + 50.0) / 100.0, 0.0, 1.0);
    vec3 colour = vec3(0.357, 0.239, 0.961);                                  // -50  violet
    colour = mix(colour, vec3(0.184, 0.357, 0.918), smoothstep(0.00, 0.15, n)); // -35  blue
    colour = mix(colour, vec3(0.090, 0.561, 0.941), smoothstep(0.15, 0.30, n)); // -20  azure
    colour = mix(colour, vec3(0.082, 0.769, 0.855), smoothstep(0.30, 0.45, n)); //  -5  cyan
    colour = mix(colour, vec3(0.208, 0.824, 0.604), smoothstep(0.45, 0.58, n)); //   8  emerald
    colour = mix(colour, vec3(0.624, 0.875, 0.290), smoothstep(0.58, 0.70, n)); //  20  lime
    colour = mix(colour, vec3(0.965, 0.843, 0.263), smoothstep(0.70, 0.80, n)); //  30  yellow
    colour = mix(colour, vec3(0.984, 0.573, 0.235), smoothstep(0.80, 0.89, n)); //  39  orange
    colour = mix(colour, vec3(0.949, 0.325, 0.247), smoothstep(0.89, 0.97, n)); //  47  red
    colour = mix(colour, vec3(1.000, 0.455, 0.380), smoothstep(0.97, 1.00, n)); //  50  coral
    return colour;
  }

  void main() {
    vec2 uv = vec2(vUv.x, clamp(vUv.y, 0.0, 1.0));
    float temperature = decodeTemp(uv);
    vec3 colour = thermalRamp(temperature);

    // Quiet isotherm rings every 5 °C give the field a chart-like texture.
    float isoValue = temperature / 5.0;
    float isoPx = max(fwidth(isoValue), 0.0001);
    float isoDist = abs(fract(isoValue - 0.5) - 0.5) / isoPx;
    float isoLine = 1.0 - smoothstep(0.0, 0.9, isoDist);
    colour *= 1.0 - 0.11 * isoLine;

    // The target band: every raw reading that rounds to uTarget.
    float targetDist = abs(temperature - uTarget);
    float inBand = 1.0 - smoothstep(0.40, 0.56, targetDist);
    float pxTemp = max(fwidth(temperature), 0.0001);
    float edgeDist = abs(targetDist - 0.5);
    float contour = 1.0 - smoothstep(pxTemp * 0.30, pxTemp * 1.25 + 0.015, edgeDist);
    float highlight = clamp(inBand * 0.22 + contour * (0.64 + 0.22 * uPulse), 0.0, 1.0);
    colour = mix(colour, vec3(1.0, 0.965, 0.88), highlight);

    // A diagonal wipe reveals the field from the north-west toward the south-east.
    float edgePos = vUv.x + (1.0 - vUv.y) * 0.35;
    float sweepPos = uReveal * 1.9;
    float mask = 1.0 - smoothstep(sweepPos - 0.22, sweepPos, edgePos);
    float scan = smoothstep(sweepPos - 0.55, sweepPos - 0.22, edgePos) * mask;
    colour += vec3(0.72, 0.90, 1.0) * scan * 0.16;

    float alpha = uOpacity * (0.76 + 0.24 * inBand) * mask;
    alpha = clamp(alpha + scan * 0.16 + contour * 0.16 * mask, 0.0, 0.95);
    gl_FragColor = vec4(colour, alpha);
  }
`;
