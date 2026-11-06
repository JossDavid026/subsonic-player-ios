import { getIdentityIconSource } from '../utils/identityAssets';
import React from 'react';
import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { useThemeStore } from '../store';

type IoniconsName = React.ComponentProps<typeof Ionicons>['name'];

interface ThemeIconProps {
    name: IoniconsName;
    size: number;
    color: string;
    style?: any;
}

export const ThemeIcon: React.FC<ThemeIconProps> = ({ name, size, color, style }) => {
    const { currentTheme } = useThemeStore();
    const useSpicetify = currentTheme.flags?.useSpicetifyIcons;
    const darkInk = [(currentTheme.colors.black ?? '#000000').toLowerCase(), '#000000', '#000'].includes(color.toLowerCase());
    const identitySource = getIdentityIconSource(currentTheme.flags?.assetPack, name, darkInk);
    if (identitySource) {
        return <Image accessible={false} source={identitySource} style={[{ width: size, height: size, opacity: color === currentTheme.colors.textSecondary ? 0.72 : 1 }, style]} contentFit="contain" />;
    }


    if (useSpicetify) {
        if (name === 'play' || name === 'pause') {
            return (
                <Image
                    source={require('../../assets/SpicetifyCat/assets/Paw.svg')}
                    style={[{ width: size, height: size }, style]}
                    tintColor={color}
                    contentFit="contain"
                />
            );
        }
        if (name === 'shuffle') {
            const isOn = color === currentTheme.colors.primary;
            const source = isOn
                ? require('../../assets/SpicetifyCat/assets/random-on.svg')
                : require('../../assets/SpicetifyCat/assets/random-off.svg');

            return (
                <Image
                    source={source}
                    style={[{ width: size, height: size }, style]}
                    tintColor={color}
                    contentFit="contain"
                />
            );
        }
        if (name === 'repeat') {
            const isOn = color === currentTheme.colors.primary;
            const source = isOn
                ? require('../../assets/SpicetifyCat/assets/cat-toy 2.svg')
                : require('../../assets/SpicetifyCat/assets/cat-toy 1.svg');

            return (
                <Image
                    source={source}
                    style={[{ width: size, height: size }, style]}
                    tintColor={color}
                    contentFit="contain"
                />
            );
        }
    }

    return <Ionicons name={name} size={size} color={color} style={style} />;
};
