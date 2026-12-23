export const EARTH_VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormalW;
  varying vec3 vPosW;

  void main() {
    vUv = uv;
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vPosW = worldPos.xyz;
    vNormalW = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

export const EARTH_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D uDayMap;
  uniform sampler2D uNightMap;
  uniform sampler2D uBumpMap;
  uniform vec3 uSunDir;
  uniform float uNightStrength;
  uniform float uNightEnabled;

  varying vec2 vUv;
  varying vec3 vNormalW;
  varying vec3 vPosW;

  void main() {
    vec3 dayTex = texture2D(uDayMap, vUv).rgb;
    vec3 nightTex = texture2D(uNightMap, vUv).rgb;
    float h = texture2D(uBumpMap, vUv).r;

    vec3 vSigmaX = dFdx(vPosW);
    vec3 vSigmaY = dFdy(vPosW);
    vec3 vN = normalize(vNormalW);
    vec3 R1 = cross(vSigmaY, vN);
    vec3 R2 = cross(vN, vSigmaX);
    float fDet = dot(vSigmaX, R1);
    float dBx = texture2D(uBumpMap, vUv + vec2(0.0006, 0.0)).r - h;
    float dBy = texture2D(uBumpMap, vUv + vec2(0.0, 0.0006)).r - h;
    vec3 vGrad = sign(fDet) * (dBx * R1 + dBy * R2);
    vec3 N = fDet != 0.0 ? normalize(abs(fDet) * vN - 1.8 * vGrad) : vN;

    float sunFlat = dot(vN, normalize(uSunDir));
    float sunDot = dot(N, normalize(uSunDir));
    float dayFactor = smoothstep(-0.11, 0.2, sunFlat);
    float nightFactor = (1.0 - smoothstep(-0.2, 0.1, sunFlat)) * uNightEnabled;

    vec3 dayColor = dayTex * (0.06 + 1.34 * pow(max(sunDot, 0.0), 0.85));

    vec3 nightBase = vec3(0.012, 0.026, 0.052) * (0.65 + 0.35 * max(-sunFlat, 0.0));
    vec3 cityGlow = nightTex * vec3(1.35, 1.08, 0.78) * (1.85 * uNightStrength);

    vec3 color = mix(nightBase, dayColor, dayFactor) + cityGlow * nightFactor;

    // Ocean sun glint from blue-channel dominance in Blue Marble imagery.
    float oceanMask = smoothstep(0.02, 0.12, dayTex.b - max(dayTex.r, dayTex.g * 0.85)) * (1.0 - smoothstep(0.22, 0.36, dayTex.r));
    vec3 viewDir = normalize(cameraPosition - vPosW);
    vec3 halfDir = normalize(normalize(uSunDir) + viewDir);
    float spec = pow(max(dot(N, halfDir), 0.0), 52.0) * oceanMask * dayFactor;
    color += vec3(0.65, 0.78, 0.9) * spec * 0.32;

    // Subtle twilight band along the terminator.
    float twilight = exp(-pow(sunFlat * 7.5, 2.0)) * 0.09;
    color += vec3(0.55, 0.26, 0.13) * twilight * uNightEnabled;

    // Surface Rayleigh limb scattering.
    float fresnel = pow(1.0 - max(dot(vN, viewDir), 0.0), 3.4);
    color += vec3(0.2, 0.52, 0.92) * fresnel * (0.06 + 0.42 * dayFactor);

    gl_FragColor = vec4(color, 1.0);
    #include <colorspace_fragment>
  }
`;

export const ATMOSPHERE_VERTEX_SHADER = /* glsl */ `
  varying vec3 vNormalW;
  varying vec3 vPosW;
  void main() {
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vPosW = worldPos.xyz;
    vNormalW = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

export const ATMOSPHERE_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uSunDir;
  varying vec3 vNormalW;
  varying vec3 vPosW;
  void main() {
    vec3 V = normalize(vPosW - cameraPosition);
    float rim = max(dot(normalize(vNormalW), V), 0.0);
    float sunFacing = smoothstep(-0.35, 0.45, dot(normalize(vNormalW), normalize(uSunDir)));
    float intensity = pow(rim, 2.4) * (0.14 + 0.86 * sunFacing);
    gl_FragColor = vec4(vec3(0.2, 0.54, 0.96) * intensity * 0.85, 1.0);
  }
`;

export const SATELLITE_VERTEX_SHADER = /* glsl */ `
  attribute float aSize;
  uniform float uMarkerScale;
  uniform float uPixelRatio;
  varying vec3 vColor;
  varying float vSizeFactor;

  void main() {
    vColor = color;
    vSizeFactor = aSize / 15.0;
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    float atten = clamp(2.9 / max(-mvPosition.z, 0.25), 0.68, 1.85);
    gl_PointSize = aSize * uMarkerScale * atten * uPixelRatio;
  }
`;

export const SATELLITE_FRAGMENT_SHADER = /* glsl */ `
  varying vec3 vColor;
  varying float vSizeFactor;

  void main() {
    vec2 centered = gl_PointCoord - vec2(0.5);
    float d = length(centered);

    float softHalo = smoothstep(0.5, 0.26, d) * 0.2;
    float rimMask = smoothstep(0.39, 0.35, d) * (1.0 - smoothstep(0.31, 0.28, d));
    float bodyMask = smoothstep(0.34, 0.3, d);
    float coreHighlight = smoothstep(0.15, 0.02, length(centered - vec2(-0.055, -0.055)));

    vec3 color = mix(vColor, vColor * 1.25 + vec3(0.12), coreHighlight * 0.55);
    color = mix(color, vec3(0.02, 0.035, 0.06), rimMask * 0.85);

    float alpha = max(max(bodyMask, rimMask), softHalo * vSizeFactor);
    if (alpha < 0.01) discard;
    gl_FragColor = vec4(color, alpha);
    #include <colorspace_fragment>
  }
`;
