import React, { useState } from 'react';
import { View } from 'react-native';
import type { TVScreenProps } from '../../navigation/tvRoutes';
import { usePlayerStore } from '../../store/playerStore';
import { TVAction, TVBack, TVFeedback, TVHeading, TVPage, TVSongs, tvStyles } from './TVUI';

export function TVQueueScreen({ navigation }: TVScreenProps<'TVQueue'>) {
    const queue = usePlayerStore(state => state.player.queue);
    const current = usePlayerStore(state => state.player.currentIndex);
    const radioActive = usePlayerStore(state => state.player.radioPrivate);
    const [limit, setLimit] = useState(50);
    const [failed, setFailed] = useState(false);
    const play = async (index: number) => {
        setFailed(false);
        try {
            await usePlayerStore.getState().playQueueIndex(index);
            navigation.goBack();
        } catch { setFailed(true); }
    };
    return <TVPage preferred="back" sidebar={false}>
        <View style={tvStyles.row}><TVBack onPress={navigation.goBack} /></View>
        <View style={tvStyles.section}><TVHeading title="Cola de reproducción"
            detail={radioActive ? 'Elige una canción de la cola para salir de Radio.'
                : queue.length ? `Canción ${Math.min(current + 1, queue.length)} de ${queue.length}` : undefined} /></View>
        {failed && <TVFeedback title="La canción todavía no está disponible en la cola" detail="Espera un momento y vuelve a seleccionarla." />}
        {queue.length ? <TVSongs namespace="queue" songs={queue.slice(0, limit)} onPlay={(_, index) => void play(index)}
            onOptions={(song, queueIndex) => navigation.push('TVTrackOptions', { song, queueIndex })} /> : <TVFeedback title="La cola está vacía" />}
        {queue.length > limit && <View style={tvStyles.section}>
            <TVAction label="Mostrar más" icon="chevron-down" focusKey="queue/more" onPress={() => setLimit(value => value + 50)} />
        </View>}
    </TVPage>;
}
