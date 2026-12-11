import React from "react";
import {
  AbsoluteFill,
  Audio,
  Img,
  OffthreadVideo,
  Sequence,
  useCurrentFrame,
  interpolate,
  staticFile,
} from "remotion";

const Scene = ({ item }) => {
  const frame = useCurrentFrame();
  const opacity = interpolate(frame, [0, 12], [0, 1], {
    extrapolateRight: "clamp",
  });

  const source = item.assetPath ? staticFile(item.assetPath) : null;

  return (
    <AbsoluteFill
      style={{
        backgroundColor: "#101820",
        justifyContent: "center",
        alignItems: "center",
        opacity,
      }}
    >
      {source && item.mediaType === "video" ? (
        <OffthreadVideo
          src={source}
          muted
          style={{ width: "100%", height: "100%", objectFit: "cover" }}
        />
      ) : source ? (
        <Img
          src={source}
          style={{ width: "100%", height: "100%", objectFit: "cover" }}
        />
      ) : null}

      {source && item.type === "COMMERCIAL" && item.mediaType === "video" ? (
        <Audio src={source} />
      ) : null}

      {item.title ? (
        <div
          style={{
            position: "absolute",
            left: "7%",
            right: "7%",
            bottom: "12%",
            padding: "24px 32px",
            color: "#fff",
            backgroundColor: "rgba(0,0,0,0.58)",
            fontSize: 42,
            fontWeight: 700,
            textAlign: "center",
          }}
        >
          {item.title}
        </div>
      ) : null}
    </AbsoluteFill>
  );
};

export const VideoComposition = ({
  timeline = [],
  musicPath,
  silencePath,
  musicVolume = 0.2,
}) => (
  <AbsoluteFill style={{ backgroundColor: "#101820" }}>
    {timeline.map((item, index) => (
  <Sequence
    key={`${item.id || item.type}-${index}`}
    from={item.startFrame}
    durationInFrames={item.durationFrames}
  >
    <Scene item={item} />
    {item.narrationPath ? (
      <Audio src={staticFile(item.narrationPath)} />
    ) : item.recordedVoicePath ? (
      <Audio
        src={staticFile(item.recordedVoicePath)}
        startFrom={item.narrationStartFrame}
      />
    ) : null}
  </Sequence>
))}

    {silencePath ? (
      <Audio src={staticFile(silencePath)} />
    ) : null}

    {musicPath ? (
      <Audio src={staticFile(musicPath)} volume={musicVolume} loop />
    ) : null}
  </AbsoluteFill>
);
