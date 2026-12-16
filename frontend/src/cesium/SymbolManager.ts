import * as Cesium from 'cesium';
import { composeSymbol } from '@/milstd/SymbolPackage';
import { describeSidc, parseSidc } from '@/milstd/sidc';
import { ON_GROUND } from '@/cesium/markers';
import { useWorkstationStore } from '@/store/workstationStore';
import { newId } from '@/utils/ids';

/** Native resolution of the composed artwork. Display size is a scale of this. */
const ARTWORK_PIXELS = 128;

const displayScale = () =>
  useWorkstationStore.getState().symbology.symbolSize / ARTWORK_PIXELS;

/** One definition of the designation label, so placing and editing produce the same thing. */
const LABEL_STYLE = {
  font: 'bold 12px sans-serif',
  fillColor: Cesium.Color.WHITE,
  outlineColor: Cesium.Color.BLACK,
  outlineWidth: 3,
  style: Cesium.LabelStyle.FILL_AND_OUTLINE,
  pixelOffset: new Cesium.Cartesian2(40, 0),
  horizontalOrigin: Cesium.HorizontalOrigin.LEFT,
  ...ON_GROUND,
};

export interface PlacedSymbol {
  id: string;
  sidc: string;
  /** Unit designation or free text drawn beside the symbol. */
  designation: string;
  longitude: number;
  latitude: number;
  description: string;
}

/**
 * Tactical symbols placed on the globe.
 *
 * Symbols are billboards rather than entities with geometry: they must keep their size and
 * orientation on screen however the camera moves, which is exactly what a billboard does. Like
 * every other marker in this application they are clamped to the terrain, so they stay on the
 * ground they were placed on when the view is tilted.
 */
export class SymbolManager {
  private entities = new Map<string, Cesium.Entity>();

  constructor(private viewer: Cesium.Viewer) {}

  /** Adds a symbol at a position and returns its record. */
  async place(sidc: string, position: { longitude: number; latitude: number }, designation = ''):
  Promise<PlacedSymbol> {
    const id = newId('symbol');
    const record: PlacedSymbol = {
      id, sidc, designation,
      longitude: position.longitude,
      latitude: position.latitude,
      description: describeSidc(parseSidc(sidc)),
    };

    // Composed once at the artwork's own resolution and scaled down for display, so changing the
    // size setting never costs a re-render and never softens the image.
    const image = await composeSymbol(sidc);
    const entity = this.viewer.entities.add({
      id,
      position: Cesium.Cartesian3.fromDegrees(position.longitude, position.latitude, 0),
      billboard: {
        image,
        scale: displayScale(),
        verticalOrigin: Cesium.VerticalOrigin.CENTER,
        horizontalOrigin: Cesium.HorizontalOrigin.CENTER,
        ...ON_GROUND,
      },
      label: designation ? { ...LABEL_STYLE, text: designation } : undefined,
      properties: { kind: 'symbol', sidc, designation },
    });

    this.entities.set(id, entity);
    return record;
  }

  /** Rebuilds an existing symbol's artwork, after the code or the artwork package changed. */
  async restyle(id: string, sidc: string) {
    const entity = this.entities.get(id);
    if (!entity?.billboard) return;
    entity.billboard.image = new Cesium.ConstantProperty(await composeSymbol(sidc));
    entity.billboard.scale = new Cesium.ConstantProperty(displayScale());

    // `addProperty` throws if the name is already registered, and re-styling a symbol that was
    // placed with its code attached is the normal case rather than the rare one — so an existing
    // entry is assigned to instead of being added again.
    const properties = entity.properties;
    if (!properties) return;
    if (properties.hasProperty('sidc')) properties.sidc = new Cesium.ConstantProperty(sidc);
    else properties.addProperty('sidc', sidc);
  }

  /**
   * Moves a placed symbol to a new position.
   *
   * The position is replaced rather than the entity being rebuilt, so the symbol keeps its
   * identity: a selection stays on it and its code and designation are untouched.
   */
  move(id: string, position: { longitude: number; latitude: number }) {
    const entity = this.entities.get(id);
    if (!entity) return false;
    entity.position = new Cesium.ConstantPositionProperty(
      Cesium.Cartesian3.fromDegrees(position.longitude, position.latitude, 0));
    return true;
  }

  /**
   * Changes the code and the label of a symbol that is already on the map.
   *
   * Editing in place rather than deleting and re-dropping keeps the symbol's identity: its
   * position stays exactly where it was put, and anything referring to it by id — a scenario
   * entity, a saved workspace — still refers to the same thing.
   */
  async edit(id: string, sidc: string, designation: string) {
    const entity = this.entities.get(id);
    if (!entity) return false;
    await this.restyle(id, sidc);

    const properties = entity.properties;
    if (properties) {
      if (properties.hasProperty('designation')) {
        properties.designation = new Cesium.ConstantProperty(designation);
      } else {
        properties.addProperty('designation', designation);
      }
    }

    if (designation) {
      const label = { ...LABEL_STYLE, text: designation };
      if (entity.label) entity.label.text = new Cesium.ConstantProperty(designation);
      else entity.label = new Cesium.LabelGraphics(label);
    } else if (entity.label) {
      entity.label.text = new Cesium.ConstantProperty('');
    }
    return true;
  }

  /** The entity for a placed symbol, if it is still on the globe. */
  get(id: string) { return this.entities.get(id); }

  /**
   * Every placed symbol, for the panel list and for saving with the workspace.
   *
   * Symbols deleted by the Delete key go through the shared geometry undo stack, which removes
   * the Cesium entity without telling this class, so anything no longer on the globe is pruned
   * here rather than lingering in the list.
   */
  list(): PlacedSymbol[] {
    const now = Cesium.JulianDate.now();
    const records: PlacedSymbol[] = [];
    for (const [id, entity] of [...this.entities]) {
      if (!this.viewer.entities.contains(entity)) { this.entities.delete(id); continue; }
      const carto = Cesium.Cartographic.fromCartesian(
        entity.position?.getValue(now) ?? Cesium.Cartesian3.ZERO);
      const sidc = String(entity.properties?.sidc?.getValue(now) ?? '');
      records.push({
        id, sidc,
        designation: String(entity.properties?.designation?.getValue(now) ?? ''),
        longitude: Cesium.Math.toDegrees(carto.longitude),
        latitude: Cesium.Math.toDegrees(carto.latitude),
        description: describeSidc(parseSidc(sidc)),
      });
    }
    return records;
  }

  remove(id: string) {
    const entity = this.entities.get(id);
    if (entity) this.viewer.entities.remove(entity);
    this.entities.delete(id);
  }

  clear() {
    for (const id of [...this.entities.keys()]) this.remove(id);
  }

  /** Applies the current size setting to every symbol already on the map. */
  applySize() {
    const scale = new Cesium.ConstantProperty(displayScale());
    for (const entity of this.entities.values()) {
      if (entity.billboard) entity.billboard.scale = scale;
    }
  }

  flyTo(id: string) {
    const entity = this.entities.get(id);
    if (entity) void this.viewer.flyTo(entity, { duration: 1 });
  }

  /**
   * Re-renders every placed symbol.
   *
   * Called after the artwork package is installed, so symbols already on the map pick up the real
   * icons instead of keeping the lettered stand-ins they were drawn with.
   */
  async refreshAll() {
    for (const [id, entity] of this.entities) {
      const sidc = entity.properties?.sidc?.getValue(Cesium.JulianDate.now());
      if (typeof sidc === 'string') await this.restyle(id, sidc);
    }
  }

  get count() { return this.entities.size; }
}
