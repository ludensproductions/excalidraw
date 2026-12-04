import clsx from "clsx";
import { useState } from "react";

import { t } from "../../i18n";

import PickerHeading from "./PickerHeading";
import {
  MAX_FAVORITE_COLORS,
  getFavoriteColors,
  toggleFavoriteColor,
} from "./colorPickerUtils";

/** colors the person keeps at hand across boards (RD-579) */
export const FavoriteColors = ({
  color,
  onChange,
}: {
  color: string | null;
  onChange: (color: string) => void;
}) => {
  const [favorites, setFavorites] = useState(getFavoriteColors);
  const isFavorite = !!color && favorites.includes(color);

  return (
    <div className="color-picker__favorites">
      <div className="color-picker__favorites-header">
        <PickerHeading>{t("colorPicker.favorites")}</PickerHeading>
        <button
          type="button"
          tabIndex={-1}
          className="color-picker__favorite-toggle"
          disabled={!color}
          onClick={() => color && setFavorites(toggleFavoriteColor(color))}
        >
          {isFavorite
            ? t("colorPicker.removeFavorite")
            : t("colorPicker.addFavorite")}
        </button>
      </div>
      {favorites.length ? (
        <div className="color-picker-content--default">
          {favorites.map((favorite) => (
            <button
              key={favorite}
              tabIndex={-1}
              type="button"
              className={clsx(
                "color-picker__button color-picker__button--large has-outline",
                {
                  active: color === favorite,
                  "is-transparent": favorite === "transparent",
                },
              )}
              onClick={() => onChange(favorite)}
              title={favorite}
              aria-label={`${t("colorPicker.favorites")}: ${favorite}`}
              style={{ "--swatch-color": favorite }}
            >
              <div className="color-picker__button-outline" />
            </button>
          ))}
        </div>
      ) : (
        <div className="color-picker__favorites-empty">
          {t("colorPicker.noFavorites", { max: MAX_FAVORITE_COLORS })}
        </div>
      )}
    </div>
  );
};
