import type { Theme } from './themeStore';

/** DVG: carbón cálido, vino y carmín con controles dorados de alto contraste. */
export const dvgTheme: Theme = {
    id: 'dvg',
    name: 'DVG',
    colors: {
        primary: '#E7C66A',
        background: 'transparent',
        surface: 'rgba(24, 9, 10, 0.86)',
        text: '#FFF7E6',
        textSecondary: '#B5A99C',
        black: '#0C0B0A',
        surfaceElevated: '#1F1A15',
        surfacePressed: '#2C1515',
        borderSubtle: '#A61B24',
        success: '#79BF8D',
        warning: '#E7C66A',
        danger: '#F27A82',
        scrim: 'rgba(12, 11, 10, 0.72)',
        lyricsActive: '#E7C66A',
    },
    flags: {
        useBackgroundImage: true,
        useGlassmorphism: true,
        backgroundImageName: 'dvg',
        assetPack: 'dvg',
        wallpaperOverlay: 'rgba(12, 11, 10, 0.20)',
    },
};

/** Colores de la paleta original de Somnia en completa, sin alterar ese proyecto. */
export const somniaTheme: Theme = {
    id: 'somnia',
    name: 'Somnia',
    colors: {
        primary: '#C188FC',
        background: 'transparent',
        surface: 'rgba(4, 3, 34, 0.86)',
        text: '#F0E3FF',
        textSecondary: '#CCA3FB',
        black: '#010008',
        surfaceElevated: '#0C0730',
        surfacePressed: '#27086B',
        borderSubtle: '#C69875',
        success: '#00DAF8',
        warning: '#F2D7AE',
        danger: '#F82762',
        scrim: 'rgba(1, 0, 8, 0.76)',
        lyricsActive: '#00DAF8',
    },
    flags: {
        useBackgroundImage: true,
        useGlassmorphism: true,
        backgroundImageName: 'somnia',
        assetPack: 'somnia',
        wallpaperOverlay: 'rgba(1, 0, 8, 0.24)',
    },
};
