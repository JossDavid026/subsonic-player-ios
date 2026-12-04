import React, { useEffect, useRef, useState } from 'react';
import { View, StyleSheet, Animated, Easing, useWindowDimensions } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useReducedMotion } from '../hooks/useReducedMotion';

const NUM_STARS = 60;
const NUM_SHOOTING_STARS = 1;

interface AnimatedBackgroundProps {
    topColor: string;
    bottomColor: string;
    starColor: string;
}

const Star = ({ color, width, height }: { color: string; width: number; height: number }) => {
    const [size] = useState(() => Math.random() < 0.5 ? 2 : 3);
    const [horizontalPosition] = useState(() => Math.random());
    const [verticalPosition] = useState(() => Math.random());
    const [opacity] = useState(() => Math.random() * 0.5 + 0.3);

    return (
        <View
            style={[
                styles.star,
                {
                    width: size,
                    height: size,
                    left: horizontalPosition * width,
                    top: verticalPosition * height,
                    backgroundColor: color,
                    opacity,
                    shadowColor: color,
                    shadowOffset: { width: 0, height: 0 },
                    shadowOpacity: 0.8,
                    shadowRadius: 4,
                    elevation: size,
                },
            ]}
        />
    );
};

const ShootingStar = ({ color, width, height }: { color: string; width: number; height: number }) => {
    const translateY = useRef(new Animated.Value(-100)).current;
    const translateX = useRef(new Animated.Value(width + 100)).current;

    useEffect(() => {
        let cancelled = false;
        let animation: Animated.CompositeAnimation | null = null;
        const animate = () => {
            if (cancelled) return;
            // Reset position: random starting point in top-right area
            const startX = Math.random() * width + width * 0.5;
            const startY = -100 + Math.random() * 100;

            translateX.setValue(startX);
            translateY.setValue(startY);

            // Random delay before starting
            const delay = Math.random() * 5000 + 2000;
            const duration = Math.random() * 1500 + 1000;

            animation = Animated.sequence([
                Animated.delay(delay),
                Animated.parallel([
                    Animated.timing(translateX, {
                        toValue: startX - width - 200, // Move diagonally left
                        duration,
                        easing: Easing.linear,
                        useNativeDriver: true,
                    }),
                    Animated.timing(translateY, {
                        toValue: startY + height + 200, // Move diagonally down
                        duration,
                        easing: Easing.linear,
                        useNativeDriver: true,
                    }),
                ]),
            ]);
            animation.start(({ finished }) => {
                if (finished && !cancelled) animate();
            });
        };

        animate();
        return () => {
            cancelled = true;
            animation?.stop();
        };
    }, [height, translateX, translateY, width]);

    return (
        <Animated.View
            style={[
                styles.shootingStarContainer,
                {
                    transform: [{ translateX }, { translateY }, { rotate: '-45deg' }],
                },
            ]}
        >
            <View style={[styles.shootingStarHead, { backgroundColor: color, shadowColor: color }]} />
            <LinearGradient
                colors={[color, 'transparent']}
                start={{ x: 0, y: 0.5 }}
                end={{ x: 1, y: 0.5 }}
                style={styles.shootingStarTail}
            />
        </Animated.View>
    );
};

export const AnimatedBackground: React.FC<AnimatedBackgroundProps> = ({
    topColor,
    bottomColor,
    starColor,
}) => {
    const { width, height } = useWindowDimensions();
    const reducedMotion = useReducedMotion();
    const [stars, setStars] = useState<number[]>([]);
    const [shootingStars, setShootingStars] = useState<number[]>([]);

    useEffect(() => {
        // Generate arrays once to prevent remounting
        const s = Array.from({ length: NUM_STARS }, (_, i) => i);
        const ss = Array.from({ length: NUM_SHOOTING_STARS }, (_, i) => i);
        setStars(s);
        setShootingStars(ss);
    }, []);

    return (
        <View style={styles.container}>
            <LinearGradient
                colors={[topColor, bottomColor]}
                style={StyleSheet.absoluteFillObject}
            />
            {stars.map((key) => (
                <Star key={`star-${key}`} color={starColor} width={width} height={height} />
            ))}
            {!reducedMotion && shootingStars.map((key) => (
                <ShootingStar key={`shooting-${key}`} color={starColor} width={width} height={height} />
            ))}
        </View>
    );
};

const styles = StyleSheet.create({
    container: {
        ...StyleSheet.absoluteFillObject,
        overflow: 'hidden',
    },
    star: {
        position: 'absolute',
        borderRadius: 50,
    },
    shootingStarContainer: {
        position: 'absolute',
        flexDirection: 'row',
        alignItems: 'center',
        width: 200,
        height: 4,
    },
    shootingStarHead: {
        width: 4,
        height: 4,
        borderRadius: 2,
        shadowOffset: { width: 0, height: 0 },
        shadowOpacity: 1,
        shadowRadius: 10,
        elevation: 5,
    },
    shootingStarTail: {
        flex: 1,
        height: 1,
        opacity: 0.5,
    },
});
