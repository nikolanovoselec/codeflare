import {
  baseVertexShaderSource, copyShaderSource, clearShaderSource, displayShaderSource,
  splatShaderSource, advectionShaderSource, divergenceShaderSource, curlShaderSource,
  vorticityShaderSource, pressureShaderSource, gradientSubtractShaderSource,
} from './splash-shaders';
import {
  getWebGLContext, compileShader, Material, Program,
  createFBO, createDoubleFBO, resizeDoubleFBO, initBlit,
  type DoubleFBO, type FBO,
} from './webgl-utils';
import {
  getResolution, scaleByPixelRatio, wrap, HSVtoRGB,
  correctDeltaX, correctDeltaY, correctRadius,
} from './splash-math';

export interface SplashConfig {
  SIM_RESOLUTION: number;
  DYE_RESOLUTION: number;
  CAPTURE_RESOLUTION: number;
  DENSITY_DISSIPATION: number;
  VELOCITY_DISSIPATION: number;
  PRESSURE: number;
  PRESSURE_ITERATIONS: number;
  CURL: number;
  SPLAT_RADIUS: number;
  SPLAT_FORCE: number;
  SHADING: boolean;
  COLOR_UPDATE_SPEED: number;
  PAUSED: boolean;
  BACK_COLOR: { r: number; g: number; b: number };
  TRANSPARENT: boolean;
}

interface SplashSimulation {
  /** Start the animation loop */
  start(): void;
  /** Halt the render loop without tearing down GL state (off-screen / hidden tab) */
  pause(): void;
  /** Resume the render loop after a pause */
  resume(): void;
  /**
   * Drive the scroll pointer to a canvas-fraction position (x and y in 0..1).
   * The first call primes the pointer without splatting; subsequent calls splat
   * a trail toward the new point. Used on touch devices (no cursor) to make the
   * fluid live and stream as the page scrolls.
   */
  pointerMove(xFrac: number, yFrac: number): void;
  /** Stop and clean up */
  destroy(): void;
}

// Keep the trail drawing while it dissipates, without running the fluid solver
// at the display refresh rate or leaving it running indefinitely at rest.
export function createSplashFrameLoop(draw: () => void, clear: () => void) {
  const interval = 1000 / 60;
  let id: number | undefined;
  let lastInput = 0;
  let lastFrame = 0;
  function frame(now: number) {
    if (now - lastInput >= 2000) {
      id = undefined;
      clear();
      return;
    }
    const intervals = Math.floor((now - lastFrame + 0.01) / interval);
    if (intervals > 0) {
      lastFrame += intervals * interval;
      draw();
    }
    id = requestAnimationFrame(frame);
  }
  return {
    wake() {
      lastInput = performance.now();
      if (id !== undefined) return;
      lastFrame = lastInput;
      id = requestAnimationFrame(frame);
    },
    stop() {
      if (id !== undefined) cancelAnimationFrame(id);
      id = undefined;
    },
  };
}

export function createSplashSimulation(canvas: HTMLCanvasElement, config: SplashConfig): SplashSimulation | null {
  let isActive = true;
  let isPaused = false;


  function pointerPrototype(this: any) {
    this.id = -1;
    this.texcoordX = 0;
    this.texcoordY = 0;
    this.prevTexcoordX = 0;
    this.prevTexcoordY = 0;
    this.deltaX = 0;
    this.deltaY = 0;
    this.down = false;
    this.moved = false;
    this.color = [0, 0, 0];
  }

  const pointers = [new (pointerPrototype as any)()];
  // A second pointer driven by page scroll on touch devices (which have no
  // cursor). Kept separate from pointers[0] so a touch-drag and a scroll never
  // fight over one pointer; applyInputs()/updateColors() iterate all pointers.
  const scrollPointer = new (pointerPrototype as any)();
  pointers.push(scrollPointer);
  let scrollPointerPrimed = false;

  const glResult = getWebGLContext(canvas);
  if (!glResult) return null;

  const { gl, ext } = glResult;
  if (!ext.supportLinearFiltering) {
    config.DYE_RESOLUTION = 256;
    config.SHADING = false;
  }

  const baseVertexShader = compileShader(gl, gl.VERTEX_SHADER, baseVertexShaderSource);
  const copyShader = compileShader(gl, gl.FRAGMENT_SHADER, copyShaderSource);
  const clearShader = compileShader(gl, gl.FRAGMENT_SHADER, clearShaderSource);
  const splatShader = compileShader(gl, gl.FRAGMENT_SHADER, splatShaderSource);
  const advectionShader = compileShader(gl, gl.FRAGMENT_SHADER, advectionShaderSource,
    ext.supportLinearFiltering ? undefined : ['MANUAL_FILTERING']);
  const divergenceShader = compileShader(gl, gl.FRAGMENT_SHADER, divergenceShaderSource);
  const curlShader = compileShader(gl, gl.FRAGMENT_SHADER, curlShaderSource);
  const vorticityShader = compileShader(gl, gl.FRAGMENT_SHADER, vorticityShaderSource);
  const pressureShader = compileShader(gl, gl.FRAGMENT_SHADER, pressureShaderSource);
  const gradientSubtractShader = compileShader(gl, gl.FRAGMENT_SHADER, gradientSubtractShaderSource);

  const blit = initBlit(gl);

  let dye: DoubleFBO, velocity: DoubleFBO, divergence: FBO, curl: FBO, pressure: DoubleFBO;

  const copyProgram = new Program(gl, baseVertexShader, copyShader);
  const clearProgram = new Program(gl, baseVertexShader, clearShader);
  const splatProgram = new Program(gl, baseVertexShader, splatShader);
  const advectionProgram = new Program(gl, baseVertexShader, advectionShader);
  const divergenceProgram = new Program(gl, baseVertexShader, divergenceShader);
  const curlProgram = new Program(gl, baseVertexShader, curlShader);
  const vorticityProgram = new Program(gl, baseVertexShader, vorticityShader);
  const pressureProgram = new Program(gl, baseVertexShader, pressureShader);
  const gradienSubtractProgram = new Program(gl, baseVertexShader, gradientSubtractShader);
  const displayMaterial = new Material(gl, baseVertexShader, displayShaderSource);

  function initFramebuffers() {
    let simRes = getResolution(gl, config.SIM_RESOLUTION);
    let dyeRes = getResolution(gl, config.DYE_RESOLUTION);
    const texType = ext.halfFloatTexType;
    const rgba = ext.formatRGBA;
    const rg = ext.formatRG;
    const r = ext.formatR;
    const filtering = ext.supportLinearFiltering ? gl.LINEAR : gl.NEAREST;
    gl.disable(gl.BLEND);

    if (!dye)
      dye = createDoubleFBO(gl, dyeRes.width, dyeRes.height, rgba.internalFormat, rgba.format, texType, filtering);
    else
      dye = resizeDoubleFBO(gl, dye, dyeRes.width, dyeRes.height, rgba.internalFormat, rgba.format, texType, filtering, copyProgram, blit);

    if (!velocity)
      velocity = createDoubleFBO(gl, simRes.width, simRes.height, rg.internalFormat, rg.format, texType, filtering);
    else
      velocity = resizeDoubleFBO(gl, velocity, simRes.width, simRes.height, rg.internalFormat, rg.format, texType, filtering, copyProgram, blit);

    divergence = createFBO(gl, simRes.width, simRes.height, r.internalFormat, r.format, texType, gl.NEAREST);
    curl = createFBO(gl, simRes.width, simRes.height, r.internalFormat, r.format, texType, gl.NEAREST);
    pressure = createDoubleFBO(gl, simRes.width, simRes.height, r.internalFormat, r.format, texType, gl.NEAREST);
  }

  function updateKeywords() {
    let displayKeywords: string[] = [];
    if (config.SHADING) displayKeywords.push('SHADING');
    displayMaterial.setKeywords(displayKeywords);
  }

  updateKeywords();
  initFramebuffers();
  let lastUpdateTime = Date.now();
  let colorUpdateTimer = 0.0;

  function generateColor() {
    // Pin to the Codeflare flare band (pink -> coral -> orange) instead of the
    // original full-spectrum rainbow, so the fluid reads as one brand colour.
    let h = Math.random() * 0.16 - 0.07;
    if (h < 0) h += 1;
    let c = HSVtoRGB(h, 0.85, 1.0);
    c.r *= 0.18;
    c.g *= 0.18;
    c.b *= 0.18;
    return c;
  }

  function updateFrame() {
    if (!isActive || isPaused) return;
    const dt = calcDeltaTime();
    if (resizeCanvas()) initFramebuffers();
    updateColors(dt);
    applyInputs();
    step(dt);
    render(null);

  }

  const loop = createSplashFrameLoop(updateFrame, () => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  });

  function calcDeltaTime() {
    let now = Date.now();
    let dt = (now - lastUpdateTime) / 1000;
    dt = Math.min(dt, 0.016666);
    lastUpdateTime = now;
    return dt;
  }

  function resizeCanvas() {
    let width = scaleByPixelRatio(canvas.clientWidth);
    let height = scaleByPixelRatio(canvas.clientHeight);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      return true;
    }
    return false;
  }

  function updateColors(dt: number) {
    colorUpdateTimer += dt * config.COLOR_UPDATE_SPEED;
    if (colorUpdateTimer >= 1) {
      colorUpdateTimer = wrap(colorUpdateTimer, 0, 1);
      pointers.forEach((p: any) => { p.color = generateColor(); });
    }
  }

  function applyInputs() {
    pointers.forEach((p: any) => {
      if (p.moved) {
        p.moved = false;
        splatPointer(p);
      }
    });
  }

  function step(dt: number) {
    gl.disable(gl.BLEND);
    curlProgram.bind();
    gl.uniform2f(curlProgram.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
    gl.uniform1i(curlProgram.uniforms.uVelocity, velocity.read.attach(0));
    blit(curl);

    vorticityProgram.bind();
    gl.uniform2f(vorticityProgram.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
    gl.uniform1i(vorticityProgram.uniforms.uVelocity, velocity.read.attach(0));
    gl.uniform1i(vorticityProgram.uniforms.uCurl, curl.attach(1));
    gl.uniform1f(vorticityProgram.uniforms.curl, config.CURL);
    gl.uniform1f(vorticityProgram.uniforms.dt, dt);
    blit(velocity.write);
    velocity.swap();

    divergenceProgram.bind();
    gl.uniform2f(divergenceProgram.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
    gl.uniform1i(divergenceProgram.uniforms.uVelocity, velocity.read.attach(0));
    blit(divergence);

    clearProgram.bind();
    gl.uniform1i(clearProgram.uniforms.uTexture, pressure.read.attach(0));
    gl.uniform1f(clearProgram.uniforms.value, config.PRESSURE);
    blit(pressure.write);
    pressure.swap();

    pressureProgram.bind();
    gl.uniform2f(pressureProgram.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
    gl.uniform1i(pressureProgram.uniforms.uDivergence, divergence.attach(0));
    for (let i = 0; i < config.PRESSURE_ITERATIONS; i++) {
      gl.uniform1i(pressureProgram.uniforms.uPressure, pressure.read.attach(1));
      blit(pressure.write);
      pressure.swap();
    }

    gradienSubtractProgram.bind();
    gl.uniform2f(gradienSubtractProgram.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
    gl.uniform1i(gradienSubtractProgram.uniforms.uPressure, pressure.read.attach(0));
    gl.uniform1i(gradienSubtractProgram.uniforms.uVelocity, velocity.read.attach(1));
    blit(velocity.write);
    velocity.swap();

    advectionProgram.bind();
    gl.uniform2f(advectionProgram.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
    if (!ext.supportLinearFiltering)
      gl.uniform2f(advectionProgram.uniforms.dyeTexelSize, velocity.texelSizeX, velocity.texelSizeY);
    let velocityId = velocity.read.attach(0);
    gl.uniform1i(advectionProgram.uniforms.uVelocity, velocityId);
    gl.uniform1i(advectionProgram.uniforms.uSource, velocityId);
    gl.uniform1f(advectionProgram.uniforms.dt, dt);
    gl.uniform1f(advectionProgram.uniforms.dissipation, config.VELOCITY_DISSIPATION);
    blit(velocity.write);
    velocity.swap();

    if (!ext.supportLinearFiltering)
      gl.uniform2f(advectionProgram.uniforms.dyeTexelSize, dye.texelSizeX, dye.texelSizeY);
    gl.uniform1i(advectionProgram.uniforms.uVelocity, velocity.read.attach(0));
    gl.uniform1i(advectionProgram.uniforms.uSource, dye.read.attach(1));
    gl.uniform1f(advectionProgram.uniforms.dissipation, config.DENSITY_DISSIPATION);
    blit(dye.write);
    dye.swap();
  }

  function render(target: any) {
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.enable(gl.BLEND);
    drawDisplay(target);
  }

  function drawDisplay(target: any) {
    let width = target == null ? gl.drawingBufferWidth : target.width;
    let height = target == null ? gl.drawingBufferHeight : target.height;
    displayMaterial.bind();
    if (config.SHADING) gl.uniform2f(displayMaterial.uniforms.texelSize, 1.0 / width, 1.0 / height);
    gl.uniform1i(displayMaterial.uniforms.uTexture, dye.read.attach(0));
    blit(target);
  }

  function splatPointer(pointer: any) {
    let dx = pointer.deltaX * config.SPLAT_FORCE;
    let dy = pointer.deltaY * config.SPLAT_FORCE;
    splat(pointer.texcoordX, pointer.texcoordY, dx, dy, pointer.color);
  }

  function clickSplat(pointer: any) {
    // Tamed from the original x10 burst: a click adds a brighter pop than a move
    // splat, but capped so the dye never approaches white — text composited over
    // the page-wide fluid keeps its AA contrast even directly under a click.
    const color = generateColor();
    color.r *= 4.0;
    color.g *= 4.0;
    color.b *= 4.0;
    let dx = 10 * (Math.random() - 0.5);
    let dy = 30 * (Math.random() - 0.5);
    splat(pointer.texcoordX, pointer.texcoordY, dx, dy, color);
  }

  function splat(x: number, y: number, dx: number, dy: number, color: any) {
    splatProgram.bind();
    gl.uniform1i(splatProgram.uniforms.uTarget, velocity.read.attach(0));
    gl.uniform1f(splatProgram.uniforms.aspectRatio, canvas.width / canvas.height);
    gl.uniform2f(splatProgram.uniforms.point, x, y);
    gl.uniform3f(splatProgram.uniforms.color, dx, dy, 0.0);
    gl.uniform1f(splatProgram.uniforms.radius, correctRadius(canvas, config.SPLAT_RADIUS / 100.0));
    blit(velocity.write);
    velocity.swap();

    gl.uniform1i(splatProgram.uniforms.uTarget, dye.read.attach(0));
    gl.uniform3f(splatProgram.uniforms.color, color.r, color.g, color.b);
    blit(dye.write);
    dye.swap();
  }

  function updatePointerDownData(pointer: any, id: number, posX: number, posY: number) {
    pointer.id = id;
    pointer.down = true;
    pointer.moved = false;
    pointer.texcoordX = posX / canvas.width;
    pointer.texcoordY = 1.0 - posY / canvas.height;
    pointer.prevTexcoordX = pointer.texcoordX;
    pointer.prevTexcoordY = pointer.texcoordY;
    pointer.deltaX = 0;
    pointer.deltaY = 0;
    pointer.color = generateColor();
  }

  function updatePointerMoveData(pointer: any, posX: number, posY: number, color: any) {
    pointer.prevTexcoordX = pointer.texcoordX;
    pointer.prevTexcoordY = pointer.texcoordY;
    pointer.texcoordX = posX / canvas.width;
    pointer.texcoordY = 1.0 - posY / canvas.height;
    pointer.deltaX = correctDeltaX(canvas, pointer.texcoordX - pointer.prevTexcoordX);
    pointer.deltaY = correctDeltaY(canvas, pointer.texcoordY - pointer.prevTexcoordY);
    pointer.moved = Math.abs(pointer.deltaX) > 0 || Math.abs(pointer.deltaY) > 0;
    pointer.color = color;
  }

  function updatePointerUpData(pointer: any) {
    pointer.down = false;
  }

  // Event handlers
  function handleMouseDown(e: MouseEvent) {
    if (!isActive || isPaused) return;
    loop.wake();
    const rect = canvas.getBoundingClientRect();
    let pointer = pointers[0];
    let posX = scaleByPixelRatio(e.clientX - rect.left);
    let posY = scaleByPixelRatio(e.clientY - rect.top);
    updatePointerDownData(pointer, -1, posX, posY);
    clickSplat(pointer);
  }

  let firstMouseMoveHandled = false;
  function handleMouseMove(e: MouseEvent) {
    if (!isActive || isPaused) return;
    loop.wake();
    const rect = canvas.getBoundingClientRect();
    let pointer = pointers[0];
    let posX = scaleByPixelRatio(e.clientX - rect.left);
    let posY = scaleByPixelRatio(e.clientY - rect.top);
    if (!firstMouseMoveHandled) {
      let color = generateColor();
      updatePointerMoveData(pointer, posX, posY, color);
      firstMouseMoveHandled = true;
    } else {
      updatePointerMoveData(pointer, posX, posY, pointer.color);
    }
  }

  function handleTouchStart(e: TouchEvent) {
    const rect = canvas.getBoundingClientRect();
    const touches = e.targetTouches;
    let pointer = pointers[0];
    for (let i = 0; i < touches.length; i++) {
      let posX = scaleByPixelRatio(touches[i].clientX - rect.left);
      let posY = scaleByPixelRatio(touches[i].clientY - rect.top);
      updatePointerDownData(pointer, touches[i].identifier, posX, posY);
    }
  }

  function handleTouchMove(e: TouchEvent) {
    if (!isActive || isPaused) return;
    loop.wake();
    const rect = canvas.getBoundingClientRect();
    const touches = e.targetTouches;
    let pointer = pointers[0];
    for (let i = 0; i < touches.length; i++) {
      let posX = scaleByPixelRatio(touches[i].clientX - rect.left);
      let posY = scaleByPixelRatio(touches[i].clientY - rect.top);
      updatePointerMoveData(pointer, posX, posY, pointer.color);
    }
  }

  function handleTouchEnd(e: TouchEvent) {
    const touches = e.changedTouches;
    let pointer = pointers[0];
    for (let i = 0; i < touches.length; i++) {
      updatePointerUpData(pointer);
    }
  }

  // Bind events
  window.addEventListener('mousedown', handleMouseDown);
  window.addEventListener('mousemove', handleMouseMove);
  window.addEventListener('touchstart', handleTouchStart);
  window.addEventListener('touchmove', handleTouchMove, false);
  window.addEventListener('touchend', handleTouchEnd);

  return {
    start() {
      loop.wake();
    },
    pause() {
      if (isPaused) return;
      isPaused = true;
      loop.stop();
    },
    resume() {
      if (!isPaused) return;
      isPaused = false;
      lastUpdateTime = Date.now();
      loop.wake();
    },
    pointerMove(xFrac: number, yFrac: number) {
      if (!isActive || isPaused) return;
      loop.wake();
      const posX = xFrac * canvas.width;
      const posY = yFrac * canvas.height;
      if (!scrollPointerPrimed) {
        // Seed position so the first real move does not splat one giant delta.
        scrollPointer.color = generateColor();
        scrollPointer.texcoordX = xFrac;
        scrollPointer.texcoordY = 1.0 - yFrac;
        scrollPointer.prevTexcoordX = scrollPointer.texcoordX;
        scrollPointer.prevTexcoordY = scrollPointer.texcoordY;
        scrollPointerPrimed = true;
        return;
      }
      updatePointerMoveData(scrollPointer, posX, posY, scrollPointer.color);
    },
    destroy() {
      isActive = false;
      loop.stop();
      window.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('touchstart', handleTouchStart);
      window.removeEventListener('touchmove', handleTouchMove);
      window.removeEventListener('touchend', handleTouchEnd);
    },
  };
}
