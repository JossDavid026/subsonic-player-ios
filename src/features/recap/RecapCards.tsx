import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import type Svg from 'react-native-svg';
import { CardArtwork, artworkKey } from './CardArtwork';
import { cardFormats, type CardFormat } from './cardLayout';
import { decodeBase64, downloadOnWeb, loadPrintCover, prepareCardDestination, renderCardPng, saveCard } from './cardExport';
import { RecapButton, recapText, type ArtworkResolver } from './RecapUI';
import { RECAP_YEAR } from './availability';
import { type RecapCard, type RecapCardId } from './story';

type PrintJob = {
  card: RecapCard;
  format: CardFormat;
  covers: ReadonlyMap<string, string>;
  resolve: (base64: string) => void;
  reject: (error: unknown) => void;
};

function PrintStage({ job }: { job: PrintJob }) {
  const svg = useRef<Svg>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (!svg.current) job.reject(new Error('No se pudo preparar la tarjeta.'));
      else void renderCardPng(svg.current, job.format).then(job.resolve, job.reject);
    });
    return () => cancelAnimationFrame(frame);
  }, [job]);
  return <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
    style={styles.printStage}>
    <CardArtwork ref={svg} card={job.card} format={job.format} width={180} covers={job.covers} />
  </View>;
}

function cardCovers(card: RecapCard, resolve: ArtworkResolver) {
  const covers = new Map<string, string>();
  for (const artwork of [card.artwork, ...card.rows?.map(row => row.artwork) ?? []]) {
    const uri = artwork && resolve(artwork);
    if (artwork && uri) covers.set(artworkKey(artwork), uri);
  }
  return covers;
}

export function RecapCards({ cards, previewWidth, resolveArtwork, canExport }: {
  cards: RecapCard[]; previewWidth: number; resolveArtwork: ArtworkResolver; canExport: () => boolean;
}) {
  const [selected, setSelected] = useState<RecapCardId>(cards[0].id);
  const [format, setFormat] = useState<CardFormat>('story');
  const [job, setJob] = useState<PrintJob>();
  const [busy, setBusy] = useState('');
  const [result, setResult] = useState('');
  const running = useRef(false);
  const disposed = useRef(false);
  const pending = useRef<PrintJob | null>(null);
  const selection = cards.find(card => card.id === selected) ?? cards[0];
  const web = Platform.OS === 'web';

  useEffect(() => {
    disposed.current = false;
    return () => {
      disposed.current = true;
      pending.current?.reject(new Error('La descarga se interrumpió.'));
    };
  }, []);

  const exportCards = async (requested: RecapCard[]) => {
    const allowed = () => !disposed.current && canExport();
    if (running.current || !allowed()) return;
    running.current = true;
    setResult('');
    setBusy('Preparando la descarga…');
    let saved = 0;
    const files: Parameters<typeof downloadOnWeb>[0] = [];
    const prepared = new Map<string, Promise<string | undefined>>();
    try {
      const destination = await prepareCardDestination();
      for (const [index, card] of requested.entries()) {
        if (!allowed()) return;
        setBusy(`Preparando tarjeta ${index + 1} de ${requested.length}…`);
        const embedded = new Map<string, string>();
        await Promise.all([...cardCovers(card, resolveArtwork)].map(async ([key, uri]) => {
          const promise = prepared.get(uri) ?? loadPrintCover(uri);
          prepared.set(uri, promise);
          const cover = await promise;
          if (cover) embedded.set(key, cover);
        }));
        if (!allowed()) return;

        const base64 = await new Promise<string>((resolve, reject) => {
          const print = { card, format, covers: embedded, resolve, reject };
          pending.current = print;
          setJob(print);
        });
        pending.current = null;
        if (!allowed()) return;
        const name = `disaylix-${RECAP_YEAR}-${card.id}-${format}.png`;
        if (destination.type === 'web') files.push({ name, bytes: decodeBase64(base64) });
        else {
          await saveCard(destination, name, base64, allowed);
          saved++;
        }
      }
      if (!allowed()) return;
      if (destination.type === 'web') downloadOnWeb(files, `disaylix-${RECAP_YEAR}-${format}.zip`);
      setResult(destination.type === 'web' ? 'Descarga preparada.' :
        destination.type === 'folder' ? `Imágenes guardadas en la carpeta elegida (${saved}).` : saved === 1
        ? 'Tarjeta guardada en Fotos. Puedes compartirla desde tu galería.'
        : `${saved} tarjetas guardadas en Fotos. Puedes compartirlas desde tu galería.`);
    } catch (error) {
      if (!allowed()) return;
      const hint = error instanceof Error && error.message.startsWith('Permite que Disaylix') ? error.message : 'Inténtalo de nuevo.';
      setResult(saved ? `Se guardaron ${saved} de ${requested.length} tarjetas. Descarga las restantes por separado.`
        : `No se pudo completar la descarga. ${hint}`);
    } finally {
      running.current = false;
      pending.current = null;
      if (!disposed.current) {
        setJob(undefined);
        setBusy('');
      }
    }
  };

  return <View style={styles.root}>
    <Text accessibilityRole="header" style={recapText.title}>Llévate el disco</Text>
    <Text style={recapText.body}>Elige una tarjeta y un formato. {web ? 'El conjunto se descarga en un ZIP.' : 'Las imágenes se guardan en tu dispositivo.'}</Text>
    <View style={styles.actions}>
      {Object.entries(cardFormats).map(([id, target]) => <RecapButton key={id}
        label={target.label} disabled={Boolean(busy)} chosen={id === format} onPress={() => {
          setFormat(id as CardFormat);
          setResult('');
        }} />)}
    </View>
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.cardPicker}>
      {cards.map(card => <RecapButton key={card.id} label={card.title} chosen={card.id === selection.id}
        disabled={Boolean(busy)} onPress={() => { setSelected(card.id); setResult(''); }} />)}
    </ScrollView>
    <View style={styles.actions}>
      <RecapButton label="Descargar tarjeta" icon="download-outline" primary disabled={Boolean(busy)} onPress={() => void exportCards([selection])} />
      {cards.length > 1 && <RecapButton label="Descargar todas" disabled={Boolean(busy)} onPress={() => void exportCards(cards)} />}
    </View>
    {Boolean(busy) && <View style={styles.feedback}><ActivityIndicator color="#FFD595" /><Text style={recapText.note} accessibilityLiveRegion="polite">{busy}</Text></View>}
    {Boolean(result) && <Text accessibilityLiveRegion="polite" style={recapText.body}>{result}</Text>}
    <View style={styles.preview} accessible accessibilityLabel={`Vista previa de ${selection.title}, formato ${cardFormats[format].label.toLowerCase()}`}>
      <CardArtwork card={selection} format={format} width={previewWidth} covers={cardCovers(selection, resolveArtwork)} />
    </View>
    {job && <PrintStage job={job} />}
  </View>;
}

const styles = StyleSheet.create({
  root: { gap: 14, minWidth: 0 },
  actions: { flexDirection: 'row', gap: 8, flexWrap: 'wrap', alignItems: 'center' },
  cardPicker: { gap: 8, paddingVertical: 2 },
  feedback: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  preview: { alignSelf: 'center', borderWidth: 1, borderColor: '#A787A2', overflow: 'hidden' },
  printStage: { position: 'absolute', left: 0, top: 112, opacity: 0.01 },
});
