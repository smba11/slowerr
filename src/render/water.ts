import * as THREE from "three";
import { globals } from "./parts";

/** Endless stylised water at sea level: a camera-following plane with animated painterly ripples. */
export class Water {
  readonly mesh: THREE.Mesh;
  private material: THREE.MeshPhongMaterial;
  readonly origin = new THREE.Vector2();
  constructor() {
    this.material = new THREE.MeshPhongMaterial({ color: 0x6fb3b0, specular: 0xfff2d8, shininess: 90, transparent: true, opacity: 0.9 });
    this.material.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = globals.uTime;
      shader.uniforms.uNight = globals.uNight;
      shader.uniforms.uOrigin = { value: this.origin };
      shader.vertexShader = "varying vec3 vWp;\n" + shader.vertexShader.replace("#include <worldpos_vertex>", "#include <worldpos_vertex>\n vWp = (modelMatrix * vec4(transformed,1.0)).xyz;");
      shader.fragmentShader =
        "uniform float uTime; uniform float uNight; uniform vec2 uOrigin; varying vec3 vWp;\n" +
        shader.fragmentShader
          .replace(
            "#include <normal_fragment_maps>",
            `#include <normal_fragment_maps>
  vec2 wp = vWp.xz + uOrigin;
  float w1 = sin(wp.x * 0.11 + uTime * 0.9 + sin(wp.y * 0.07) * 2.0);
  float w2 = sin(wp.y * 0.13 - uTime * 0.7 + sin(wp.x * 0.05) * 2.5);
  float w3 = sin((wp.x + wp.y) * 0.31 + uTime * 1.7);
  vec3 pn = normalize(vec3(w1 * 0.12 + w3 * 0.05, 1.0, w2 * 0.12 + w3 * 0.04));
  normal = normalize((viewMatrix * vec4(pn, 0.0)).xyz);`,
          )
          .replace(
            "#include <color_fragment>",
            `#include <color_fragment>
  vec2 wq = vWp.xz + uOrigin;
  float band = smoothstep(0.55, 1.0, sin(wq.x * 0.045 + sin(wq.y * 0.03) * 3.0 + uTime * 0.25) * sin(wq.y * 0.05 - uTime * 0.2));
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.82, 0.93, 0.9), band * 0.25);
  diffuseColor.rgb *= mix(1.0, 0.35, uNight);`,
          );
    };
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(12000, 12000, 1, 1), this.material);
    this.mesh.rotation.x = -Math.PI / 2;
    this.mesh.position.y = 0;
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
  }
  update(camX: number, camZ: number, originX: number, originZ: number) {
    this.mesh.position.set(camX, -0.05, camZ);
    this.origin.set(originX, originZ);
  }
  dispose() {
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}
