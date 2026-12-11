import React from "react";
import { Composition } from "remotion";
import { VideoComposition } from "./VideoComposition.jsx";

export const RemotionRoot = () => (
  <Composition
    id="DiraFlowLongFormVideo"
    component={VideoComposition}
    width={1920}
    height={1080}
    fps={30}
    durationInFrames={81000}
    defaultProps={{
      timeline: [],
      musicPath: null,
      musicVolume: 0.2,
      width: 1920,
      height: 1080,
      fps: 30,
      durationInFrames: 81000,
    }}
    calculateMetadata={({ props }) => ({
      width: props.width,
      height: props.height,
      fps: props.fps,
      durationInFrames: props.durationInFrames,
    })}
  />
);
