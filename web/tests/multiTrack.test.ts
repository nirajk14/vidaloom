import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { useProjectStore } from '../src/stores/projectStore';
import { assetRegistry } from '../src/engine/media/assetRegistry';
import { CaptionLayer, LayerSchema } from '../src/types/project';
import { validateProject } from '../src/engine/project/projectSchema';

function srtFile(name: string, text = 'Hello') {
  return new File([`1\n00:00:01,000 --> 00:00:02,000\n${text}`], name, { type: 'text/plain' });
}

function captionLayers() {
  return useProjectStore
    .getState()
    .project.layers.filter((l): l is CaptionLayer => l.type === 'caption');
}

describe('Milestone 4: multi-track management', () => {
  let urlCounter = 0;

  beforeEach(() => {
    useProjectStore.getState().resetProject();
    assetRegistry.revokeAll();
    urlCounter = 0;
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:url-${++urlCounter}`);
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('attaches multiple subtitle tracks with language labels, all placed by the renderer', async () => {
    await useProjectStore.getState().importMediaFile(srtFile('show.en.srt'));
    await useProjectStore.getState().importMediaFile(srtFile('show.ja.srt'));

    const layers = captionLayers();
    expect(layers).toHaveLength(2);
    expect(layers.map((l) => l.language)).toEqual(['English', 'Japanese']);
    // No per-track stacking: every subtitle track covers the frame; the renderer places it
    for (const l of layers) expect(l.transform).toEqual({ x: 0, y: 0, width: 1, height: 1 });
    expect(layers.every((l) => l.offset === 0)).toBe(true);
  });

  it('a new alternative subtitle track becomes the active one', async () => {
    await useProjectStore.getState().importMediaFile(srtFile('en.srt'));
    await useProjectStore.getState().importMediaFile(srtFile('ja.srt'));

    const [en, ja] = captionLayers();
    expect(en.visible).toBe(false);
    expect(ja.visible).toBe(true);

    // Re-enabling English disables Japanese
    useProjectStore.getState().setTrackEnabled(en.id, true);
    expect(captionLayers().map((l) => l.visible)).toEqual([true, false]);
  });

  it('concurrent subtitle tracks can be shown together', async () => {
    await useProjectStore.getState().importMediaFile(srtFile('en.srt'));
    await useProjectStore.getState().importMediaFile(srtFile('notes.srt'));
    const [en, notes] = captionLayers();

    useProjectStore.getState().setTrackRole(notes.id, 'concurrent');
    useProjectStore.getState().setTrackEnabled(en.id, true);
    expect(captionLayers().map((l) => l.visible)).toEqual([true, true]);
  });

  it('switching a visible track to alternative disables its other alternatives', async () => {
    await useProjectStore.getState().importMediaFile(srtFile('en.srt'));
    await useProjectStore.getState().importMediaFile(srtFile('ja.srt'));
    const [en, ja] = captionLayers();
    useProjectStore.getState().setTrackRole(en.id, 'concurrent');
    useProjectStore.getState().setTrackEnabled(en.id, true);
    expect(captionLayers().map((l) => l.visible)).toEqual([true, true]);

    useProjectStore.getState().setTrackRole(en.id, 'alternative');
    expect(captionLayers().find((l) => l.id === ja.id)?.visible).toBe(false);
    expect(captionLayers().find((l) => l.id === en.id)?.visible).toBe(true);
  });

  it('sets track offsets with millisecond precision, including negatives', async () => {
    await useProjectStore.getState().importMediaFile(srtFile('en.srt'));
    const [layer] = captionLayers();

    useProjectStore.getState().setTrackOffset(layer.id, 0.1 + 0.2);
    expect(captionLayers()[0].offset).toBe(0.3);

    useProjectStore.getState().setTrackOffset(layer.id, -1.2346);
    expect(captionLayers()[0].offset).toBe(-1.235);

    useProjectStore.getState().setTrackOffset(layer.id, Number.NaN);
    expect(captionLayers()[0].offset).toBe(-1.235);
  });

  it('removing a track removes only that track and revokes its object URL', async () => {
    const a = await useProjectStore.getState().importMediaFile(srtFile('en.srt'));
    const b = await useProjectStore.getState().importMediaFile(srtFile('ja.srt'));
    const [enLayer] = captionLayers();

    useProjectStore.getState().removeTrack(enLayer.id);

    const { project } = useProjectStore.getState();
    expect(project.layers).toHaveLength(1);
    expect(project.assets.map((x) => x.id)).toEqual([b.id]);
    expect(assetRegistry.getUrl(a.id)).toBeUndefined();
    expect(assetRegistry.getUrl(b.id)).toBeDefined();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:url-1');
    expect(URL.revokeObjectURL).not.toHaveBeenCalledWith('blob:url-2');
  });

  it('keeps an asset that is still referenced by another layer', async () => {
    const asset = await useProjectStore.getState().importMediaFile(srtFile('en.srt'));
    const [first] = captionLayers();
    useProjectStore.getState().addLayer({ ...first, id: 'copy' });

    useProjectStore.getState().removeTrack(first.id);

    expect(useProjectStore.getState().project.assets.map((x) => x.id)).toEqual([asset.id]);
    expect(assetRegistry.getUrl(asset.id)).toBeDefined();
  });

  it('removeAsset clears the selection when the selected layer is removed', async () => {
    const asset = await useProjectStore.getState().importMediaFile(srtFile('en.srt'));
    expect(useProjectStore.getState().selectedLayerId).not.toBeNull();

    useProjectStore.getState().removeAsset(asset.id);
    expect(useProjectStore.getState().selectedLayerId).toBeNull();
  });

  it('mutes and sets volume on audio tracks independently', () => {
    const base = { type: 'audio', startTime: 0, endTime: 5, zIndex: 0 };
    const music = LayerSchema.parse({ ...base, id: 'music', name: 'Music', assetId: 'm' });
    const voice = LayerSchema.parse({ ...base, id: 'voice', name: 'Voice', assetId: 'v' });
    useProjectStore.getState().addLayer(music);
    useProjectStore.getState().addLayer(voice);

    useProjectStore.getState().updateLayer('music', { muted: true });
    useProjectStore.getState().updateLayer('voice', { volume: 0.4 });

    const [m, v] = useProjectStore.getState().project.layers;
    expect(m.type === 'audio' && m.muted).toBe(true);
    expect(v.type === 'audio' && v.muted).toBe(false);
    expect(v.type === 'audio' && v.volume).toBe(0.4);
  });

  it('projects saved before Milestone 4 still load, with track defaults filled in', () => {
    const legacy = {
      id: 'p',
      version: 1,
      name: 'Old project',
      settings: { width: 1920, height: 1080, fps: 30, duration: 10, backgroundColor: '#000' },
      assets: [],
      layers: [
        { id: 'a', name: 'A', type: 'audio', assetId: 'x', startTime: 0, endTime: 5, zIndex: 0 },
        { id: 'c', name: 'C', type: 'caption', startTime: 0, endTime: 5, zIndex: 1 },
      ],
      createdAt: 0,
      updatedAt: 0,
    };
    const project = validateProject(legacy);
    expect(project.layers[0]).toMatchObject({ offset: 0, muted: false, trackRole: 'concurrent' });
    expect(project.layers[1]).toMatchObject({ offset: 0, trackRole: 'alternative' });
  });
});

describe('Track order and imports', () => {
  beforeEach(() => {
    useProjectStore.getState().resetProject();
    assetRegistry.revokeAll();
    let n = 0;
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:url-${++n}`);
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  });

  afterEach(() => vi.restoreAllMocks());

  const names = () => useProjectStore.getState().project.layers.map((l) => l.name);

  it('moves a track within its section only', async () => {
    const store = useProjectStore.getState();
    store.addLayer(
      LayerSchema.parse({
        id: 'v1', name: 'V1', type: 'video', assetId: 'a', startTime: 0, endTime: 10, zIndex: 0,
      })
    );
    await store.importMediaFile(srtFile('one.srt'));
    store.addLayer(
      LayerSchema.parse({
        id: 'v2', name: 'V2', type: 'video', assetId: 'b', startTime: 0, endTime: 10, zIndex: 0,
      })
    );
    await store.importMediaFile(srtFile('two.srt'));
    const [one, two] = captionLayers();
    expect(names()).toEqual(['V1', one.name, 'V2', two.name]);

    // Down: swaps with the next track of the same section, skipping other sections
    store.moveTrack('v1', 1);
    expect(names()).toEqual(['V2', one.name, 'V1', two.name]);
    // Already last in its section: no change
    store.moveTrack('v1', 1);
    expect(names()).toEqual(['V2', one.name, 'V1', two.name]);
    store.moveTrack(two.id, -1);
    expect(names()).toEqual(['V2', two.name, 'V1', one.name]);
  });
});

describe('Subtitle-only projects', () => {
  it('last as long as the shown subtitles', async () => {
    const { computeCompositionDuration } = await import('../src/engine/timeline/trackOffset');
    const project = validateProject({
      ...useProjectStore.getState().project,
      layers: [
        LayerSchema.parse({
          id: 'c', name: 'Subs', type: 'caption', subtitleAssetId: 's', startTime: 0, endTime: 10,
          zIndex: 0, visible: true, offset: 2,
        }),
      ],
    });
    expect(computeCompositionDuration(project, { s: 30 })).toBe(33); // offset + last cue + 1s
  });
});
