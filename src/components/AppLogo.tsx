import React from 'react';
import { Image, useWindowDimensions } from 'react-native';

const logo = require('../../assets/splash.png');

export function AppLogo({ maxWidth }: { maxWidth: number }) {
  const { width, height } = useWindowDimensions();
  const logoWidth = Math.min(maxWidth, width * 0.8, height * 0.42);

  return <Image source={logo} resizeMode="contain" accessible accessibilityLabel="Disaylix"
    style={{ width: logoWidth, aspectRatio: 1112 / 940 }} />;
}
