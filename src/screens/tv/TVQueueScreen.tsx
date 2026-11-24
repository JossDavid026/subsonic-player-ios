import React, { useState } from 'react';
import { View } from 'react-native';
import TrackPlayer from 'react-native-track-player';
import type { TVScreenProps } from '../../navigation/tvRoutes';
import { usePlayerStore } from '../../store/playerStore';
import { TVAction, TVBack, TVFeedback, TVHeading, TVPage, TVSongs, tvStyles } from './TVUI';

export function TVQueueScreen({ navigation }: TVScreenProps<'TVQueue'>) {
    const queue = usePlayerStore(state => state.player.queue);
    const current = usePlayerStore(state => state.player.currentIndex);
    const [limit, setLimit] = useState(50);
    const [failed, setFailed] = useState(false);
    const play = async (index: number) => {
        setFailed(false);
        try {
            await usePlayerStore.getState().ensureNativeQueueSynced();
            const nativeQueue = await TrackPlayer.getQueue();
            const wanted = queue[index]?.id;
            const nativeIndex = nativeQueue[index]?.id === wanted && wanted
                ? index : nativeQueue.findIndex(track => track.id === wanted);
            if (nativeIndex < 0) throw new Error('Track not in native queue');
            await TrackPlayer.skip(nativeIndex);
            await TrackPlayer.play();
            navigation.goBack();
        } catch { setFailed(true); }
    };
    return <TVPage preferred="back" sidebar={false}>
        <View style={tvStyles.row}><TVBack onPress={navigation.goBack} /></View>
        <View style={tvStyles.section}><TVHeading title="Cola de reproducción"
            detail={queue.length ? `Canción ${Math.min(current + 1, queue.length)} de ${queue.length}` : undefined} /></View>
        {failed && <TVFeedback title="La canción todavía no está disponible en la cola" detail="Espera un momento y vuelve a seleccionarla." />}
        {queue.length ? <TVSongs namespace="queue" songs={queue.slice(0, limit)} onPlay={(_, index) => void play(index)}
            onOptions={(song, queueIndex) => navigation.push('TVTrackOptions', { song, queueIndex })} /> : <TVFeedback title="La cola está vacía" />}
        {queue.length > limit && <View style={tvStyles.section}>
            <TVAction label="Mostrar más" icon="chevron-down" focusKey="queue/more" onPress={() => setLimit(value => value + 50)} />
        </View>}
    </TVPage>;
}
