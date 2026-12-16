import * as Cesium from 'cesium';

export class ClusterManager {
  configure(source: Cesium.EntityCluster, enabled: boolean, pixelRange = 40, minimumClusterSize = 3) {
    source.enabled = enabled;
    source.pixelRange = pixelRange;
    source.minimumClusterSize = minimumClusterSize;
  }
}
