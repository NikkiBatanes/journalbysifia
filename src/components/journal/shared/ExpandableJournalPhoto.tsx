import {needsJournalPhotoResolution, resolveJournalPhoto} from '../../../storage/journalManagedPhoto';
import React, {useEffect, useRef, useState} from 'react';
import {
  Image,
  View,
  type ImageStyle,
  StyleProp,
  StyleSheet,
  TouchableOpacity,
  type LayoutChangeEvent,
} from 'react-native';

import ThemedText from '../../common/ThemedText';
import {Colors} from '../../../theme/colors';
import {triggerLightHaptic} from '../../../utils/haptics';

export const ExpandableJournalPhoto = ({
  uri,
  imageStyle,
  accessibilityLabel = 'Journal photo',
  onImageResult,
  onReplace,
}: {
  uri?: string;
  imageStyle?: StyleProp<ImageStyle>;
  accessibilityLabel?: string;
  onReplace?: () => void;
  onImageResult?: (loaded: boolean) => void;
}) => {
  const [failedUri, setFailedUri] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [aspectRatio, setAspectRatio] = useState<number | null>(null);
  const [availableWidth, setAvailableWidth] = useState(0);

  useEffect(() => {
    setExpanded(false);
    setFailedUri(null);
    setAspectRatio(null);
  }, [uri]);

  const [attempt, setAttempt] = useState(0);
  const [preview, setPreview] = useState<{reference: string; file: string} | null>(null);
  const needsResolution = needsJournalPhotoResolution(uri);
  const displayUri = needsResolution ? (preview?.reference === uri ? preview?.file : undefined) : uri;
  const imageResult = useRef(onImageResult);
  useEffect(() => {
    imageResult.current = onImageResult;
  }, [onImageResult]);
  useEffect(() => {
    if (!uri || !needsResolution) {return;}
    let active = true;
    setPreview(null);
    resolveJournalPhoto(uri).then(file => {
      if (active) {setPreview({reference: uri, file});}
    }).catch(() => {
      if (active) {
        setFailedUri(uri);
        imageResult.current?.(false);
      }
    });
    return () => {active = false;};
  }, [uri, needsResolution, attempt]);

  const toggle = () => {
    triggerLightHaptic();
    setExpanded(current => !current);
  };

  const onLayout = ({nativeEvent}: LayoutChangeEvent) => {
    const nextWidth = nativeEvent.layout.width;
    if (nextWidth > 0 && nextWidth !== availableWidth) {
      setAvailableWidth(nextWidth);
    }
  };

  if (!uri || failedUri === uri) {
    return (
      <View style={styles.unavailable}>
        <ThemedText style={styles.message}>Photo unavailable</ThemedText>
        {Boolean(uri) && (
          <TouchableOpacity accessibilityRole="button" onPress={() => {setFailedUri(null); setAttempt(value => value + 1);}}>
            <ThemedText style={styles.action}>Retry photo</ThemedText>
          </TouchableOpacity>
        )}
        {onReplace && (
          <TouchableOpacity accessibilityRole="button" onPress={onReplace}>
            <ThemedText style={styles.action}>Choose replacement photo</ThemedText>
          </TouchableOpacity>
        )}
      </View>
    );
  }

  if (!displayUri) {
    return <View style={styles.unavailable}><ThemedText>Opening photo…</ThemedText></View>;
  }

  return (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityState={{expanded}}
      accessibilityLabel={`${expanded ? 'Collapse' : 'Expand'} ${accessibilityLabel.toLowerCase()}`}
      activeOpacity={0.9}
      style={styles.container}
      onLayout={onLayout}
      onPress={toggle}>
      <Image
        source={{uri: displayUri}}
        style={[
          imageStyle,
          expanded && {
            width: '100%',
            height:
              availableWidth > 0 && aspectRatio
                ? availableWidth / aspectRatio
                : 220,
            borderRadius: 16,
          },
        ]}
        onError={() => {
          setFailedUri(uri);
          onImageResult?.(false);
        }}
        resizeMode={expanded ? 'contain' : 'cover'}
        onLoad={({nativeEvent}) => {
          const {width, height} = nativeEvent.source;
          const loaded = width > 0 && height > 0;
          onImageResult?.(loaded);
          if (loaded) {
            setAspectRatio(width / height);
          }
        }}
      />
    </TouchableOpacity>
  );
};

const styles = StyleSheet.create({
  unavailable: {
    padding: 16,
    paddingRight: 48,
    backgroundColor: Colors.hopeWhite,
    borderRadius: 16,
    alignItems: 'flex-start',
  },
  message: {color: Colors.text},
  action: {color: Colors.sage, paddingVertical: 12, textDecorationLine: 'underline'},
  container: {
    width: '100%',
    alignSelf: 'stretch',
    borderRadius: 16,
    overflow: 'hidden',
  },
});

export default ExpandableJournalPhoto;
